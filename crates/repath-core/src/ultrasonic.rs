//! An ultrasonic distance sensor, the HC-SR04: a pulse on TRIG sends a burst of
//! sound, and ECHO is high for as long as the sound took to come back.
//!
//! Figures from the module's manual (Cytron, V1.0):
//!
//! - TRIG high for at least 10 µs starts a measurement, when it falls.
//! - The burst is 8 cycles at 40 kHz. ECHO rises when it has been sent.
//! - ECHO is high for 58 µs for each centimetre, there and back.
//! - The range is 2 to 400 cm.
//!
//! With nothing in range ECHO stays high for [`NO_ECHO`]. The manual does not
//! give that figure; it is the one usually measured. A trigger while a
//! measurement is under way is ignored, as the module is not listening to it.
//!
//! The distance is a voltage, 1 V for each metre, on a node nothing else is on,
//! read halfway through the burst. That makes it a level like any other source's:
//! a hand can move it during a run, and the run goes on.

use crate::digital::{DigitalDevice, EvalCtx, Logic, NetId};

/// The shortest pulse on TRIG that starts a measurement, in seconds. A hair
/// under the 10 µs asked for: a sketch that waits exactly that long is right.
pub const MIN_TRIGGER: f64 = 9.9e-6;
/// Eight cycles at 40 kHz.
pub const BURST: f64 = 8.0 / 40e3;
/// How long ECHO is high for each metre.
pub const PER_METRE: f64 = 58e-4;
/// The nearest and the farthest it measures, in metres. Nearer, it answers the nearest.
pub const NEAREST: f64 = 0.02;
pub const FARTHEST: f64 = 4.0;
/// How long ECHO is high with nothing in range.
pub const NO_ECHO: f64 = 38e-3;
/// A pulse on the net the device wakes itself with.
const WAKE_PULSE: f64 = 10e-9;

/// How long ECHO is high for something `metres` away.
pub fn echo_width(metres: f64) -> f64 {
    if metres <= FARTHEST { metres.max(NEAREST) * PER_METRE } else { NO_ECHO }
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Phase {
    Idle,
    /// The burst is out until `sent`; what is in front is read at `look`.
    Sending {
        look: f64,
        sent: f64,
        metres: Option<f64>,
    },
    /// ECHO is high until then.
    Hearing {
        until: f64,
    },
}

#[derive(Debug, Clone)]
pub struct Ultrasonic {
    pub name: String,
    trigger: NetId,
    echo: NetId,
    /// A net of its own, to be evaluated again when the burst is sent.
    wake: NetId,
    inputs: Vec<NetId>,
    outputs: Vec<NetId>,
    distance: Vec<usize>,
    /// When TRIG rose, while it is high.
    rose: Option<f64>,
    phase: Phase,
}

impl Ultrasonic {
    /// `wake` is a net nobody else drives, and `distance` the analog node with
    /// 1 V on it for each metre.
    pub fn new(
        name: impl Into<String>,
        trigger: NetId,
        echo: NetId,
        wake: NetId,
        distance: usize,
    ) -> Self {
        Self {
            name: name.into(),
            trigger,
            echo,
            wake,
            inputs: vec![trigger, wake],
            outputs: vec![echo, wake],
            distance: vec![distance],
            rose: None,
            phase: Phase::Idle,
        }
    }

    fn busy(&self, now: f64) -> bool {
        match self.phase {
            Phase::Idle => false,
            Phase::Sending { .. } => true,
            Phase::Hearing { until } => now < until,
        }
    }
}

impl DigitalDevice for Ultrasonic {
    fn name(&self) -> &str {
        &self.name
    }
    fn kind(&self) -> &'static str {
        "ultrasonic"
    }
    fn input_nets(&self) -> &[NetId] {
        &self.inputs
    }
    fn output_nets(&self) -> &[NetId] {
        &self.outputs
    }

    fn initialize(&mut self, ctx: &mut EvalCtx) {
        ctx.drive(0, self.echo, Logic::Low, 0.0);
        ctx.drive(1, self.wake, Logic::Low, 0.0);
    }

    fn evaluate(&mut self, ctx: &mut EvalCtx) {
        if let Phase::Sending { sent, metres, .. } = self.phase
            && ctx.now >= sent
        {
            let width = echo_width(metres.unwrap_or(f64::INFINITY));
            self.phase = Phase::Hearing { until: ctx.now + width };
            ctx.drive(0, self.echo, Logic::High, 0.0);
            ctx.drive(0, self.echo, Logic::Low, width);
        }
        let high = ctx.read(self.trigger) == Logic::High;
        match (high, self.rose) {
            (true, None) => self.rose = Some(ctx.now),
            (false, Some(rose)) => {
                self.rose = None;
                if ctx.now - rose >= MIN_TRIGGER && !self.busy(ctx.now) {
                    self.phase = Phase::Sending {
                        look: ctx.now + BURST / 2.0,
                        sent: ctx.now + BURST,
                        metres: None,
                    };
                    ctx.drive(1, self.wake, Logic::High, BURST);
                    ctx.drive(1, self.wake, Logic::Low, BURST + WAKE_PULSE);
                }
            }
            _ => {}
        }
    }

    fn reset(&mut self) {
        self.rose = None;
        self.phase = Phase::Idle;
    }

    fn analog_nodes(&self) -> &[usize] {
        &self.distance
    }

    fn sample_due(&self) -> Option<f64> {
        match self.phase {
            Phase::Sending { look, metres: None, .. } => Some(look),
            _ => None,
        }
    }

    fn take_sample(&mut self, voltages: &[f64]) {
        if let (Phase::Sending { metres, .. }, [volts]) = (&mut self.phase, voltages) {
            *metres = Some(*volts);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::digital::{DigitalDomain, Halt, LogicSource};

    /// The edges of ECHO by `until`, for TRIG going high and low at `edges`
    /// with something `metres(t)` away at each instant.
    fn echo(edges: &[f64], until: f64, metres: impl Fn(f64) -> f64) -> Vec<(f64, Logic)> {
        let mut domain = DigitalDomain::new();
        let (trigger, echo, wake) =
            (domain.add_net("trig"), domain.add_net("echo"), domain.add_net("wake"));
        domain.add_device(Box::new(
            LogicSource::new("SRC", trigger, Logic::Low).operated_at(edges.iter().copied()),
        ));
        domain.add_device(Box::new(Ultrasonic::new("U1", trigger, echo, wake, 7)));
        domain.initialize();
        loop {
            let settled = domain.settle_until(until, false, usize::MAX);
            if settled.halt != Halt::Sample {
                break;
            }
            domain.deliver_samples(settled.time, |at, node| {
                assert_eq!(node, 7);
                metres(at)
            });
        }
        domain
            .take_log()
            .iter()
            .filter(|t| t.net == echo && t.time > 0.0)
            .map(|t| (t.time, t.state))
            .collect()
    }

    const T: f64 = 1e-3;

    #[test]
    fn echo_is_58_microseconds_a_centimetre_after_the_burst() {
        for cm in [2.0, 10.0, 100.0, 400.0] {
            let edges = echo(&[T, T + 10e-6], 0.1, |_| cm / 100.0);
            assert_eq!(edges.iter().map(|e| e.1).collect::<Vec<_>>(), [Logic::High, Logic::Low]);
            let rise = edges[0].0 - (T + 10e-6);
            assert!((rise - 200e-6).abs() < 1e-9, "{rise}");
            let width = edges[1].0 - edges[0].0;
            assert!((width - cm * 58e-6).abs() < 1e-9, "{cm} cm: {width}");
        }
    }

    #[test]
    fn a_trigger_under_10_microseconds_does_nothing() {
        assert!(echo(&[T, T + 5e-6], 0.1, |_| 1.0).is_empty());
    }

    #[test]
    fn nothing_in_range_holds_echo_for_the_time_out() {
        let edges = echo(&[T, T + 10e-6], 0.1, |_| 4.5);
        assert!((edges[1].0 - edges[0].0 - NO_ECHO).abs() < 1e-9);
    }

    #[test]
    fn a_trigger_during_a_measurement_is_ignored_and_one_after_it_is_not() {
        // 1 m is 5.8 ms of ECHO: the second trigger lands in it.
        let edges = echo(&[T, T + 1e-5, 3e-3, 3.02e-3, 0.06, 0.06002], 0.1, |_| 1.0);
        assert_eq!(edges.len(), 4);
        assert!((edges[2].0 - (0.06002 + BURST)).abs() < 1e-9);
    }

    #[test]
    fn the_distance_is_the_one_at_the_burst() {
        let edges = echo(&[T, T + 1e-5, 0.06, 0.06002], 0.1, |t| if t < 0.03 { 1.0 } else { 0.5 });
        assert!((edges[1].0 - edges[0].0 - 5.8e-3).abs() < 1e-9);
        assert!((edges[3].0 - edges[2].0 - 2.9e-3).abs() < 1e-9);
    }
}
