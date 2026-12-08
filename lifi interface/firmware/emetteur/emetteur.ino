// ===== ÉMETTEUR LiFi (ESP32-C3 SuperMini) - VERSION STABLE USB =====
// Le PC envoie des paquets par USB : [seq_hi][seq_lo][len][payload...]
// L'ESP32 ajoute préambule + mot de sync + CRC16 et émet en Manchester sur la LED.
// Il répond 'K' au PC quand la trame est partie ('E' en cas d'erreur).
//
// Arduino IDE : carte "ESP32C3 Dev Module", "USB CDC On Boot" = Enabled.

#include "soc/gpio_struct.h"

const int PIN_MODE = 0;   // GPIO0 : 1 pendant l'envoi, 0 au repos
const int PIN_DATA = 1;   // GPIO1 : 0 = LED allumée / repos, 1 = LED éteinte (logique inversée)

const uint32_t FREQ_BIT    = 32000;   // débit Manchester (identique au récepteur)
const int      MAX_PAYLOAD = 64;      // octets de données par trame (identique au récepteur)

uint32_t cyclesDemiBit;
uint32_t tNext;

uint16_t crc16(const uint8_t* d, size_t n) {
  uint16_t c = 0xFFFF;
  for (size_t i = 0; i < n; i++) {
    c ^= (uint16_t)d[i] << 8;
    for (int b = 0; b < 8; b++) c = (c & 0x8000) ? (uint16_t)((c << 1) ^ 0x1021) : (uint16_t)(c << 1);
  }
  return c;
}

inline void demiBit(bool allumee) {
  // Écriture directe dans les registres GPIO (beaucoup plus précis que digitalWrite)
  if (allumee) {
    GPIO.out_w1tc.val = (1UL << PIN_DATA); // LOW = LED allumée
  } else {
    GPIO.out_w1ts.val = (1UL << PIN_DATA); // HIGH = LED éteinte
  }
  tNext += cyclesDemiBit;
  while ((int32_t)(ESP.getCycleCount() - tNext) < 0) { }
}

// Manchester : bit 1 = allumée puis éteinte ; bit 0 = éteinte puis allumée
void envoyerBit(bool b) { demiBit(b); demiBit(!b); }

void envoyerOctet(uint8_t o) {
  for (int i = 7; i >= 0; i--) envoyerBit((o >> i) & 1);
}

void emettreTrame(const uint8_t* f, size_t n) {
  GPIO.out_w1ts.val = (1UL << PIN_MODE);           // Active le mode émission sur GPIO 0

  tNext = ESP.getCycleCount();
  for (int i = 0; i < 4; i++) envoyerOctet(0xAA);  // préambule : 10101010...
  envoyerOctet(0x2D);                              // mot de synchronisation
  envoyerOctet(0xD4);
  for (size_t i = 0; i < n; i++) envoyerOctet(f[i]);

  GPIO.out_w1tc.val = (1UL << PIN_DATA);           // Repos : GPIO 1 à 0
  GPIO.out_w1tc.val = (1UL << PIN_MODE);           // Repos : GPIO 0 à 0
}

void setup() {
  pinMode(PIN_MODE, OUTPUT);
  pinMode(PIN_DATA, OUTPUT);

  GPIO.out_w1tc.val = (1UL << PIN_DATA);
  GPIO.out_w1tc.val = (1UL << PIN_MODE);

  cyclesDemiBit = (uint32_t)getCpuFrequencyMhz() * 1000000UL / (2UL * FREQ_BIT);

  Serial.setRxBufferSize(1024);
  Serial.setTimeout(1000);
  Serial.begin(115200);
  delay(300);
}

void loop() {
  if (Serial.available() < 3) {
    yield(); // Laisse respirer la pile USB-CDC au repos
    return;
  }

  uint8_t buf[3 + MAX_PAYLOAD + 2];
  Serial.readBytes(buf, 3);
  uint8_t len = buf[2];

  // Requête d'identification USB réservée
  if (buf[0] == 0xFF && buf[1] == 0xFF && len == 0xFF) {
    Serial.print("LIFI/1 TX\n");
    return;
  }

  if (len > MAX_PAYLOAD) {
    while (Serial.available()) Serial.read();
    Serial.write('E');
    return;
  }
  if (Serial.readBytes(buf + 3, len) != len) {
    Serial.write('E');
    return;
  }

  uint16_t crc = crc16(buf, 3 + len);
  buf[3 + len]     = crc >> 8;
  buf[3 + len + 1] = crc & 0xFF;

  emettreTrame(buf, 3 + len + 2);

  Serial.write('K');
  yield(); // Assure l'envoi immédiat du paquet USB vers le PC
}
