//! Where a debugger wants a program stopped, and what it sees there.
//!
//! The engine knows addresses and stack pointers and nothing about source code:
//! which lines there are, and which addresses a step ends at, is worked out by
//! whoever has the program's debug information. See docs/design/debugger.md.

use std::sync::LazyLock;

use super::machine::{FLASH_WORDS, PC_MASK};

/// A stack pointer the program is never asked to have.
const NEVER: u16 = u16::MAX;

/// The end of a step: the program is stopped before the first of `targets` it
/// reaches.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Step {
    /// Word addresses, each with the lowest stack pointer to stop there with.
    ///
    /// The stack grows down, so a deeper call of the same function runs the same
    /// addresses with a lower stack pointer: this is what tells the two apart.
    pub targets: Vec<(u16, u16)>,
    /// Stop in an interrupt handler too, if one is run on the way. A handler that
    /// was already running when the step began is not an interruption of it.
    pub interrupts: bool,
}

/// The addresses a program is stopped before.
#[derive(Debug, Clone)]
pub(super) struct Traps {
    /// The lowest stack pointer to stop with, for each word of the flash: the
    /// lower of the two below, so that the run loop makes one comparison.
    floors: Box<[u16]>,
    breakpoints: Vec<u16>,
    step: Option<Step>,
}

impl Traps {
    /// `None` when there is nothing to stop at, and so nothing to check.
    pub fn new(breakpoints: Vec<u16>, step: Option<Step>) -> Option<Self> {
        if breakpoints.is_empty() && step.is_none() {
            return None;
        }
        let mut floors = vec![NEVER; FLASH_WORDS].into_boxed_slice();
        let targets = step.iter().flat_map(|s| s.targets.iter().copied());
        for (word, floor) in targets.chain(breakpoints.iter().map(|&word| (word, 0))) {
            if let Some(f) = floors.get_mut(usize::from(word)) {
                *f = (*f).min(floor);
            }
        }
        Some(Self { floors, breakpoints, step })
    }

    /// The addresses of nothing at all, for a run that has to look at each.
    pub fn none() -> &'static Self {
        static NONE: LazyLock<Traps> = LazyLock::new(|| Traps {
            floors: vec![NEVER; FLASH_WORDS].into_boxed_slice(),
            breakpoints: Vec::new(),
            step: None,
        });
        &NONE
    }

    pub fn breakpoints(&self) -> &[u16] {
        &self.breakpoints
    }

    pub fn step(&self) -> Option<&Step> {
        self.step.as_ref()
    }

    /// Whether the program is to be stopped before the instruction at `pc`.
    /// `interrupted` is asked only when that depends on it.
    #[inline]
    pub fn hit(&self, pc: u16, sp: u16, interrupted: impl FnOnce() -> bool) -> bool {
        let floor = self.floors[usize::from(pc & PC_MASK)];
        if floor == NEVER || sp < floor {
            return false;
        }
        self.breakpoints.contains(&pc)
            || self.step.as_ref().is_some_and(|step| step.interrupts || !interrupted())
    }
}

/// A chip's registers and memory at one instant.
#[derive(Debug, Clone, PartialEq)]
pub struct Snapshot {
    /// Seconds from the start of the run.
    pub time: f64,
    /// Word address of the next instruction.
    pub pc: u16,
    pub sp: u16,
    pub sreg: u8,
    /// The data space as a program reads it: r0 to r31, the I/O registers, RAM.
    pub data: Vec<u8>,
    /// Whether a debugger has the program stopped, rather than looking at it at
    /// an instant another chip was stopped at.
    pub stopped: bool,
}

#[cfg(test)]
mod tests {
    use super::super::asm::*;
    use super::super::machine::tests::machine;
    use super::super::machine::{Machine, Stop, Watch};
    use super::*;

    /// `sei`, then nothing but NOPs, with Timer0's overflow interrupt on and its
    /// handler, at word 32, a NOP and a `reti`.
    fn interruptible() -> Machine {
        let mut program = vec![nop(); 40];
        program[0] = sei();
        program[33] = reti();
        let mut m = machine(&program);
        m.write(0x6E, 1);
        m
    }

    fn run(m: &mut Machine, traps: &Option<Traps>) -> (Stop, u16) {
        let stop = m.run_until(30, &Watch::default(), traps.as_ref());
        (stop, m.registers().0)
    }

    #[test]
    fn it_stops_before_the_instruction_and_goes_on_with_it() {
        let mut m = interruptible();
        let traps = Traps::new(vec![5, 6], None);
        assert_eq!(run(&mut m, &traps), (Stop::Trap(5), 5));
        // Asked again without being let go, it stays where it is.
        assert_eq!(run(&mut m, &traps), (Stop::Trap(5), 5));
        m.release();
        assert_eq!(run(&mut m, &traps), (Stop::Trap(6), 6));
    }

    #[test]
    fn an_interrupt_ahead_of_the_instruction_does_not_stop_it_there_twice() {
        // Let go with an interrupt waiting: the handler comes first, and then the
        // instruction it was stopped before, which has been stopped at already.
        let mut m = interruptible();
        let traps = Traps::new(vec![5, 7], None);
        assert_eq!(run(&mut m, &traps), (Stop::Trap(5), 5));
        m.raise_timer_flags(0, 1);
        m.release();
        // Four cycles to the vector, a NOP, four of `reti`, then words 5 and 6.
        assert_eq!(run(&mut m, &traps), (Stop::Trap(5 + 4 + 1 + 4 + 2), 7));
    }

    #[test]
    fn an_instruction_let_go_with_nowhere_left_to_stop_is_stopped_at_the_next_time() {
        // Word 1 jumps to itself: every pass is at one address with one stack pointer.
        let mut m = machine(&[nop(), rjmp(-1)]);
        let traps = Traps::new(vec![1], None);
        assert_eq!(run(&mut m, &traps), (Stop::Trap(1), 1));
        m.release();
        assert_eq!(m.run_until(9, &Watch::default(), None), Stop::Limit);
        assert_eq!(run(&mut m, &traps), (Stop::Trap(9), 1));
    }

    #[test]
    fn a_step_passes_over_a_handler_run_on_the_way_and_a_breakpoint_does_not() {
        let step = |interrupts| Some(Step { targets: vec![(32, 0), (8, 0)], interrupts });
        for (breakpoints, step, pc) in [
            (vec![], step(false), 8),
            (vec![], step(true), 32),
            (vec![32], step(false), 32),
            (vec![32], None, 32),
        ] {
            let mut m = interruptible();
            assert_eq!(run(&mut m, &Traps::new(vec![5], None)), (Stop::Trap(5), 5));
            m.raise_timer_flags(0, 1);
            m.release();
            m.begin_step();
            assert_eq!(run(&mut m, &Traps::new(breakpoints, step)).1, pc);
        }
    }

    #[test]
    fn a_target_is_not_one_with_the_stack_too_deep() {
        let mut m = interruptible();
        let (_, sp, _) = m.registers();
        let at = |floor| Some(Step { targets: vec![(5, floor)], interrupts: false });
        assert_eq!(run(&mut m, &Traps::new(vec![], at(sp + 1))).0, Stop::Limit);
        let mut m = interruptible();
        assert_eq!(run(&mut m, &Traps::new(vec![], at(sp))).0, Stop::Trap(5));
    }

    #[test]
    fn nothing_to_stop_at_is_nothing_to_check() {
        assert!(Traps::new(Vec::new(), None).is_none());
    }
}
