/**
 * The sketches the Uno examples carry in their Sketch box. Each does what the
 * example's hand-assembled program does (see the comment above each program in
 * examples.ts), so Compile on an example builds that example's own sketch.
 */

/** The blink with a counter on the serial port and a button on D2 copied to D12. */
export const BLINK_SKETCH = `// Blinks the LED on pin 13 every half second. Each time it comes on, sends the
// next digit of a count; each time it goes off, a newline. The button on pin 2
// lights the LED on pin 12 while it is held.

unsigned long next = 0;
bool on = false;
char digit = '0';

void setup() {
  Serial.begin(9600);
  pinMode(13, OUTPUT);
  pinMode(12, OUTPUT);
  pinMode(2, INPUT_PULLUP);
}

void loop() {
  digitalWrite(12, !digitalRead(2));   // pressed pulls pin 2 low
  if (millis() >= next) {
    next += 500;
    on = !on;
    digitalWrite(13, on);
    if (on) {
      digit = digit == '9' ? '0' : digit + 1;
      Serial.write(digit);
    } else {
      Serial.write('\\n');
    }
  }
}`;

/** A MAX7219 8×8 matrix on the SPI, with LedControl's set-up words written directly. */
export const MATRIX_SKETCH = `// A MAX7219 8x8 matrix on the SPI: DIN on 11, CLK on 13, CS on 10.
// Shows a smiley and a heart, half a second each.
#include <SPI.h>

const byte SMILEY[8] = {0x3C, 0x42, 0xA5, 0x81, 0xA5, 0x99, 0x42, 0x3C};
const byte HEART[8]  = {0x00, 0x66, 0xFF, 0xFF, 0xFF, 0x7E, 0x3C, 0x18};

void send(byte address, byte value) {
  digitalWrite(10, LOW);
  SPI.transfer(address);
  SPI.transfer(value);
  digitalWrite(10, HIGH);          // the rising edge latches the word
}

void show(const byte* picture) {
  for (byte row = 0; row < 8; row++) send(row + 1, picture[row]);
  delay(500);
}

void setup() {
  pinMode(10, OUTPUT);
  digitalWrite(10, HIGH);
  SPI.begin();
  SPI.beginTransaction(SPISettings(8000000, MSBFIRST, SPI_MODE0));
  send(0x0F, 0);   // test off
  send(0x0B, 7);   // scan all eight rows
  send(0x09, 0);   // no decode
  send(0x0A, 8);   // intensity
  send(0x0C, 1);   // on
}

void loop() {
  show(SMILEY);
  show(HEART);
}`;

/** The first line of Twinkle, Twinkle, Little Star on a buzzer at pin 11. */
export const MELODY_SKETCH = `// The first line of Twinkle, Twinkle, Little Star on the buzzer at pin 11.

const int C = 523, D = 587, E = 659, F = 698, G = 784, A = 880;

// A note of 'ms' milliseconds, then 50 ms of silence.
void note(int frequency, int ms) {
  tone(11, frequency, ms);
  delay(ms + 50);
}

void setup() {}

void loop() {
  note(C, 250); note(C, 250); note(G, 250); note(G, 250);
  note(A, 250); note(A, 250); note(G, 550);
  note(F, 250); note(F, 250); note(E, 250); note(E, 250);
  note(D, 250); note(D, 250); note(C, 550);
  delay(700);
}`;

/** The Arduino Servo library's Knob example. */
export const KNOB_SKETCH = `// Knob: the potentiometer on A0 turns the servo on pin 9 from 0 to 180 degrees.
#include <Servo.h>

Servo servo;

void setup() {
  servo.attach(9);
}

void loop() {
  int reading = analogRead(A0);                 // 0 to 1023
  servo.write(map(reading, 0, 1023, 0, 180));   // 0 to 180 degrees
  delay(15);
}`;

/** A 74HC595 driving a seven-segment digit, counting 0 to 9. */
export const COUNT_SKETCH = `// Counts 0 to 9 on a seven-segment digit through a 74HC595, one number every half second.
// D8 is its data, D12 its shift clock and D10 its latch.

// Segments a to g are bits 0 to 6.
const byte DIGITS[10] = {0x3F, 0x06, 0x5B, 0x4F, 0x66, 0x6D, 0x7D, 0x07, 0x7F, 0x6F};

void setup() {
  pinMode(8, OUTPUT);
  pinMode(10, OUTPUT);
  pinMode(12, OUTPUT);
}

void loop() {
  for (byte digit = 0; digit < 10; digit++) {
    digitalWrite(10, LOW);
    shiftOut(8, 12, MSBFIRST, DIGITS[digit]);
    digitalWrite(10, HIGH);        // the latch: all eight reach the outputs
    delay(500);
  }
}`;

/** The Arduino Button sketch, with the button to 5V and its own pull-down. */
export const BUTTON_SKETCH = `// Button: the LED on pin 13 is on while the button on pin 2 is held.
// The button joins pin 2 to 5V, and a resistor pulls it down when released.

void setup() {
  pinMode(13, OUTPUT);
  pinMode(2, INPUT);
}

void loop() {
  digitalWrite(13, digitalRead(2));
}`;

/** The Arduino AnalogReadSerial sketch, with a longer pause. */
export const POT_SKETCH = `// AnalogReadSerial: sends the potentiometer on A0, 0 to 1023, on serial
// about ten times a second.

void setup() {
  Serial.begin(9600);
}

void loop() {
  Serial.println(analogRead(A0));
  delay(100);
}`;

export const MOTOR_SKETCH = `// Fade, on a motor: pin 9 drives its transistor, and the speed goes up and down.
const int MOTOR = 9;
int duty = 0;     // 0 to 255
int change = 5;

void setup() {
  pinMode(MOTOR, OUTPUT);
}

void loop() {
  analogWrite(MOTOR, duty);
  duty += change;
  if (duty == 0 || duty == 255) change = -change;
  delay(30);
}`;

export const DISTANCE_SKETCH = `// Distance: an HC-SR04 with TRIG on pin 9 and ECHO on pin 10. Sound takes 58 us for each cm, there and back.
const int TRIG = 9;
const int ECHO = 10;

void setup() {
  Serial.begin(9600);
  pinMode(TRIG, OUTPUT);
  pinMode(ECHO, INPUT);
}

void loop() {
  digitalWrite(TRIG, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG, LOW);
  unsigned long us = pulseIn(ECHO, HIGH, 30000);
  if (us == 0) {
    Serial.println("no echo");
  } else {
    Serial.println(us / 58);
  }
  delay(100);
}`;

export const THERMOMETER_SKETCH = `// Thermometer: a TMP36 on A0, 500 mV at 0 degrees C and 10 mV more for each degree.

void setup() {
  Serial.begin(9600);
}

void loop() {
  float volts = analogRead(A0) * 5.0 / 1024;
  float celsius = (volts - 0.5) * 100;
  Serial.println(celsius, 1);
  delay(100);
}`;
