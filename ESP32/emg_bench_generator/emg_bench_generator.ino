#include <Arduino.h>
#include <math.h>
#include <esp_arduino_version.h>

#if !defined(CONFIG_IDF_TARGET_ESP32)
#error "Usar ESP32 clasico, como ESP32-WROOM-32."
#endif

// Orden: isquiotibial izquierdo, derecho,
//        cuadriceps izquierdo, derecho.
const uint8_t PINES[4] = {25, 26, 27, 32};

const uint32_t PWM_HZ = 62500;
const uint8_t PWM_BITS = 8;

const uint32_t MUESTREO_HZ = 2000;
const uint32_t INTERVALO_US = 1000000 / MUESTREO_HZ;

const uint16_t N = 2000;
const float DOS_PI = 6.28318530718f;

const float CADENCIA_RPM = 60.0f;
const float AMPLITUD = 95.0f;

// Tablas: señal irregular simplificada y senoide de prueba.
int8_t tablaEMG[N];
int8_t tablaSeno[N];

enum Modo {
  REPOSO,
  PEDALEO,
  COMPARACION,
  SECUENCIA
};

Modo modo = REPOSO;
float amplitudBanco = AMPLITUD;

uint16_t indice = 0;
float fasePedaleo = 0.0f;
float factorDerecho = 1.0f;

uint32_t proximaMuestra;
uint32_t inicioSecuencia;

bool iniciarPWM(uint8_t canal) {
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  return ledcAttachChannel(
    PINES[canal], PWM_HZ, PWM_BITS, canal
  );
#else
  double frecuencia = ledcSetup(canal, PWM_HZ, PWM_BITS);
  ledcAttachPin(PINES[canal], canal);
  return frecuencia > 0;
#endif
}

void escribirPWM(uint8_t canal, uint8_t valor) {
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcWriteChannel(canal, valor);
#else
  ledcWrite(canal, valor);
#endif
}

void ponerReposo() {
  for (uint8_t c = 0; c < 4; c++) {
    escribirPWM(c, 128);
  }
}

// Ráfaga suave centrada en una parte del ciclo.
// Estos tiempos son ilustrativos, no un modelo fisiológico validado.
float envolvente(float fase, float centro) {
  float distancia = fase - centro;

  if (distancia > 0.5f) distancia -= 1.0f;
  if (distancia < -0.5f) distancia += 1.0f;

  const float SEMIANCHO = 0.25f;
  float d = fabsf(distancia);

  if (d >= SEMIANCHO) return 0.0f;

  return 0.5f * (
    1.0f + cosf(PI * distancia / SEMIANCHO)
  );
}

void cambiarModo(Modo nuevo) {
  ponerReposo();
  modo = nuevo;
  indice = 0;
  fasePedaleo = 0.0f;
  proximaMuestra = micros() + INTERVALO_US;
}

void leerComandos() {
  if (!Serial.available()) return;

  char comando = Serial.read();

  switch (comando) {
    case 'p':
    case 'P':
      cambiarModo(PEDALEO);
      Serial.println("PEDALEO: patron artificial a 60 rpm.");
      break;

    case '1':
    case '2':
    case '3':
      amplitudBanco = (comando - '0') * 25.0f;
      cambiarModo(COMPARACION);
      Serial.printf("BANCO: 100 Hz, nivel %c (%.0f cuentas PWM).\n", comando, amplitudBanco);
      break;

    case 'c':
    case 'C':
      amplitudBanco = AMPLITUD;
      cambiarModo(COMPARACION);
      Serial.println("COMPARACION: misma senoide en 4 canales.");
      break;

    case 'r':
    case 'R':
      cambiarModo(REPOSO);
      Serial.println("REPOSO: salidas fijas, sin oscilacion.");
      break;

    case 'a':
    case 'A':
      factorDerecho = 0.70f;
      Serial.println("PEDALEO: amplitud derecha al 70%.");
      break;

    case 'n':
    case 'N':
      factorDerecho = 1.0f;
      Serial.println("PEDALEO: amplitudes bilaterales iguales.");
      break;

    case 't':
    case 'T':
      amplitudBanco = AMPLITUD;
      cambiarModo(SECUENCIA);
      Serial.println("SECUENCIA: 5 s reposo; luego senal continua.");
      Serial.flush();
      inicioSecuencia = millis();
      proximaMuestra = micros() + INTERVALO_US;
      break;
  }
}

void setup() {
  Serial.begin(115200);

  // Crear señales de un segundo de duración.
  for (uint16_t i = 0; i < N; i++) {
    float t = (float)i / MUESTREO_HZ;

    // Mezcla de frecuencias: señal artificial irregular.
    float emg =
        sinf(DOS_PI * 55.0f * t)
      + 0.8f * sinf(DOS_PI * 93.0f * t + 0.7f)
      + 0.6f * sinf(DOS_PI * 137.0f * t + 1.3f)
      + 0.3f * sinf(DOS_PI * 181.0f * t + 2.1f);

    tablaEMG[i] = (int8_t)lroundf(100.0f * emg / 2.7f);

    tablaSeno[i] = (int8_t)lroundf(
      100.0f * sinf(DOS_PI * 100.0f * t)
    );
  }

  bool correcto = true;

  for (uint8_t c = 0; c < 4; c++) {
    if (!iniciarPWM(c)) correcto = false;
  }

  if (!correcto) {
    Serial.println("ERROR: no se pudo configurar el PWM.");
    while (true) delay(1000);
  }

  ponerReposo();

  Serial.println();
  Serial.println("SIMULADOR EMG - 4 CANALES");
  Serial.println("P: pedaleo artificial");
  Serial.println("C: misma senal de 100 Hz en los 4 canales");
  Serial.println("1/2/3: banco a 100 Hz, niveles de 25/50/75 cuentas PWM");
  Serial.println("R: reposo");
  Serial.println("A: reducir amplitud derecha al 70% en pedaleo");
  Serial.println("N: restaurar amplitud derecha");
  Serial.println("T: 5 segundos reposo y luego senal continua");
  Serial.println("Inicio en REPOSO. Enviar una letra para elegir.");
  Serial.flush();

  proximaMuestra = micros() + INTERVALO_US;
}

void loop() {
  leerComandos();

  uint32_t ahora = micros();

  if ((int32_t)(ahora - proximaMuestra) < 0) return;

  // Evitar ráfagas de muestras si el programa se demora.
  if ((uint32_t)(ahora - proximaMuestra) >= INTERVALO_US) {
    proximaMuestra = ahora;
  }

  proximaMuestra += INTERVALO_US;

  bool senalComparacion = (modo == COMPARACION);

  if (modo == SECUENCIA) {
    senalComparacion =
      (uint32_t)(millis() - inicioSecuencia) >= 5000;
  }

  float faseDerecha = fasePedaleo + 0.5f;
  if (faseDerecha >= 1.0f) faseDerecha -= 1.0f;

  for (uint8_t c = 0; c < 4; c++) {
    float valor = 128.0f;

    if (senalComparacion) {
      // Exactamente la misma señal digital en todos.
      valor += amplitudBanco * tablaSeno[indice] / 100.0f;

    } else if (modo == PEDALEO) {
      bool derecho = (c == 1 || c == 3);
      bool cuadriceps = (c == 2 || c == 3);

      float fase = derecho ? faseDerecha : fasePedaleo;
      float centro = cuadriceps ? 0.20f : 0.65f;
      float amplitudLado = derecho ? factorDerecho : 1.0f;

      float activacion = envolvente(fase, centro);

      valor += AMPLITUD
             * amplitudLado
             * activacion
             * tablaEMG[indice] / 100.0f;
    }

    int salida = (int)lroundf(valor);
    salida = constrain(salida, 0, 255);

    escribirPWM(c, (uint8_t)salida);
  }

  indice++;
  if (indice >= N) indice = 0;

  fasePedaleo += CADENCIA_RPM / (60.0f * MUESTREO_HZ);
  if (fasePedaleo >= 1.0f) fasePedaleo -= 1.0f;
}
