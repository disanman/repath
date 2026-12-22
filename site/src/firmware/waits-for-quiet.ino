// Pin 2 is on U1. LOW is pressed.
const unsigned long QUIET = 400; // µs

bool seen = false;
bool pressed = false;
unsigned long changed = 0;
int presses = 0;

void setup() {
  pinMode(2, INPUT);
  pinMode(LED_BUILTIN, OUTPUT);
  pinMode(A0, OUTPUT);
  Serial.begin(115200);
}

void loop() {
  bool now = digitalRead(2) == LOW;
  if (now != seen) {
    seen = now;
    changed = micros();
  }
  if (seen == pressed || micros() - changed < QUIET) return;
  pressed = seen;
  digitalWrite(LED_BUILTIN, pressed);
  digitalWrite(A0, pressed);
  if (pressed) Serial.println(++presses);
}
