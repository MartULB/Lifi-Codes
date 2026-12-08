// ===== RÉCEPTEUR LiFi (ESP32-C3 SuperMini) - VERSION RMT MATÉRIEL =====
// Utilise le périphérique matériel RMT (1 MHz = résolution 1 µs) pour capturer
// le signal du comparateur sur GPIO0 sans interrompre le CPU à chaque front.
// Garantit la stabilité du port USB-CDC (évite ClearCommError / perte COM).
//
// Protocole de sortie vers le PC (USB) :
//   [0xA5][0x5A][seq_hi][seq_lo][len][payload...]      trame valide
//   [0xA5][0x5A][0xFF][0xFF][0xFF]                      trame reçue avec CRC faux
//
// Arduino IDE : carte "ESP32C3 Dev Module", "USB CDC On Boot" = Enabled.

#include "driver/rmt_rx.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"

const int PIN_RX = 0;

const uint32_t FREQ_BIT    = 32000;   // débit Manchester (identique à l'émetteur)
const int      MAX_PAYLOAD = 64;      // identique à l'émetteur

// ---- Paramètres RMT & Filtre anti-bruit matériel ----
const uint32_t RMT_RES_HZ     = 1000000; // 1 MHz => 1 tick = 1 µs
const uint32_t FREQ_MAX_BRUIT = 40000;   // Plafond à 40 kHz
// Filtre anti-parasite matériel. Sur l'ESP32-C3 il est limité à 255 cycles de l'horloge RMT
// (80 MHz) soit ~3187 ns : au-delà, rmt_receive() refuse de démarrer et rien n'est reçu.
// 3000 ns reste bien sous le demi-bit (~15.6 µs) ; le tri fin des durées est fait par classer().
const uint32_t GLITCH_FILTER_NS = 3000;
// Fin de paquet RMT si la ligne reste stable plus de 3 demi-bits (~47 µs)
const uint32_t IDLE_TIMEOUT_NS  = (uint32_t)(3.0f * (1e9f / (2.0f * FREQ_BIT)));

const uint16_t SYNC_NORMAL  = 0x2DD4;
const uint16_t SYNC_INVERSE = 0xD22B;

// ---- Buffers RMT ----
#define RMT_BUF_SYMBOLS 512
static rmt_channel_handle_t rx_chan = NULL;
static QueueHandle_t rx_queue = NULL;
static rmt_symbol_word_t raw_symbols[2][RMT_BUF_SYMBOLS]; // Double buffer ping-pong
static uint8_t buf_idx = 0;

struct RxPacket {
  rmt_symbol_word_t* symbols;
  size_t num_symbols;
};

// Callback exécuté uniquement en fin de rafale/trame (très faible charge CPU)
static bool IRAM_ATTR rmt_rx_done_callback(rmt_channel_handle_t channel, const rmt_rx_done_event_data_t *edata, void *user_data) {
  BaseType_t high_task_wakeup = pdFALSE;
  RxPacket pkt = { edata->received_symbols, edata->num_symbols };
  xQueueSendFromISR(rx_queue, &pkt, &high_task_wakeup);
  return high_task_wakeup == pdTRUE;
}

void demarrerReceptionRMT() {
  rmt_receive_config_t receive_config = {
    .signal_range_min_ns = GLITCH_FILTER_NS, // Filtre anti-bruit matériel intégré
    .signal_range_max_ns = IDLE_TIMEOUT_NS,  // Déclenche la fin de trame au repos
  };
  rmt_symbol_word_t* current_buf = raw_symbols[buf_idx];
  buf_idx ^= 1;
  rmt_receive(rx_chan, current_buf, sizeof(raw_symbols[0]), &receive_config);
}

// ---- Décodeur Manchester ----
enum Etat { RECHERCHE, SYNC, TRAME };
Etat etat = RECHERCHE;

const float T_DEMI = 1e6f / (2.0f * FREQ_BIT); // ~15.625 µs

int      nbLongs = 0;
bool     phaseMilieu = false;
uint16_t reg = 0;
int      nbBitsSync = 0;
bool     inverse = false;

uint8_t  trame[3 + MAX_PAYLOAD + 2];
int      nOctets = 0, nbBits = 0, total = 0;
uint8_t  cur = 0;

uint16_t crc16(const uint8_t* d, size_t n) {
  uint16_t c = 0xFFFF;
  for (size_t i = 0; i < n; i++) {
    c ^= (uint16_t)d[i] << 8;
    for (int b = 0; b < 8; b++) c = (c & 0x8000) ? (uint16_t)((c << 1) ^ 0x1021) : (uint16_t)(c << 1);
  }
  return c;
}

void raz() {
  etat = RECHERCHE;
  nbLongs = 0;
  reg = 0;
  phaseMilieu = false;
}

void finTrame() {
  uint16_t crcRecu = ((uint16_t)trame[total - 2] << 8) | trame[total - 1];
  if (crc16(trame, total - 2) == crcRecu) {
    Serial.write((uint8_t)0xA5);
    Serial.write((uint8_t)0x5A);
    Serial.write(trame, total - 2);
  } else {
    const uint8_t err[5] = {0xA5, 0x5A, 0xFF, 0xFF, 0xFF};
    Serial.write(err, 5);
  }
  raz();
}

void octetBit(bool b) {
  cur = (uint8_t)((cur << 1) | (b ? 1 : 0));
  if (++nbBits < 8) return;
  trame[nOctets++] = cur;
  nbBits = 0;
  cur = 0;
  if (nOctets == 3) {
    if (trame[2] > MAX_PAYLOAD) { raz(); return; }
    total = 5 + trame[2];
  }
  if (nOctets >= 3 && nOctets == total) finTrame();
}

void bitRecu(bool b) {
  reg = (uint16_t)((reg << 1) | (b ? 1 : 0));
  if (etat == SYNC) {
    nbBitsSync++;
    if (reg == SYNC_NORMAL || reg == SYNC_INVERSE) {
      inverse = (reg == SYNC_INVERSE);
      etat = TRAME;
      nOctets = 0; nbBits = 0; cur = 0; total = 0;
    } else if (nbBitsSync > 48) {
      raz();
    }
  } else if (etat == TRAME) {
    octetBit(b != inverse);
  }
}

int classer(uint32_t dt) {
  if (dt < 0.5f * T_DEMI) return 0;
  if (dt < 1.5f * T_DEMI) return 1;
  if (dt < 2.5f * T_DEMI) return 2;
  return 0;
}

// Traite un palier mesuré par le RMT (durée dt en µs, niveau pendant ce palier)
void traiterPalier(uint32_t dt, uint8_t niveauPendantPalier) {
  if (dt == 0) return; // Fin de trame (durée 0 envoyée par le RMT)
  int c = classer(dt);
  if (c == 0) { raz(); return; }

  // En Manchester, la valeur du bit correspond au niveau de la première moitié du bit
  bool bit = (niveauPendantPalier == 1);

  if (etat == RECHERCHE) {
    if (c == 2) {
      nbLongs++;
      bitRecu(bit);
    } else if (nbLongs >= 8) {
      etat = SYNC;
      phaseMilieu = false;
      nbBitsSync = 0;
    } else {
      nbLongs = 0;
    }
    return;
  }

  if (phaseMilieu) {
    if (c == 1) {
      phaseMilieu = false;
    } else {
      phaseMilieu = true;
      bitRecu(bit);
    }
  } else {
    if (c == 1) {
      phaseMilieu = true;
      bitRecu(bit);
    } else {
      raz();
    }
  }
}

void setup() {
  Serial.begin(115200);
  delay(500); // Laisse le temps au port USB-CDC de s'initialiser proprement

  rx_queue = xQueueCreate(4, sizeof(RxPacket));

  rmt_rx_channel_config_t rx_chan_config = {
    .gpio_num = (gpio_num_t)PIN_RX,
    .clk_src = RMT_CLK_SRC_DEFAULT,
    .resolution_hz = RMT_RES_HZ,
    .mem_block_symbols = 64, // Taille du bloc matériel ESP32-C3
  };
  ESP_ERROR_CHECK(rmt_new_rx_channel(&rx_chan_config, &rx_chan));

  rmt_rx_event_callbacks_t cbs = {
    .on_recv_done = rmt_rx_done_callback,
  };
  ESP_ERROR_CHECK(rmt_rx_register_event_callbacks(rx_chan, &cbs, NULL));
  ESP_ERROR_CHECK(rmt_enable(rx_chan));

  demarrerReceptionRMT();
}

void loop() {
  // 1. Requête d'identification USB
  static uint8_t octetsIdentification = 0;
  for (int i = 0; i < 16 && Serial.available(); i++) {
    if (Serial.read() != 0xFF) {
      octetsIdentification = 0;
    } else if (++octetsIdentification == 3) {
      Serial.print("LIFI/1 RX\n");
      octetsIdentification = 0;
    }
  }

  // 2. Traitement des paquets capturés par le matériel RMT
  RxPacket pkt;
  if (xQueueReceive(rx_queue, &pkt, pdMS_TO_TICKS(1)) == pdTRUE) {
    // On relance immédiatement l'écoute sur le second buffer pendant qu'on décode
    demarrerReceptionRMT();

    for (size_t i = 0; i < pkt.num_symbols; i++) {
      traiterPalier(pkt.symbols[i].duration0, pkt.symbols[i].level0);
      traiterPalier(pkt.symbols[i].duration1, pkt.symbols[i].level1);
    }
    raz(); // Fin de la rafale optique
  }
}
