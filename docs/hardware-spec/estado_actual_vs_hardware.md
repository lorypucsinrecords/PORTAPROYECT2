# Inventario Base del Proyecto Actual vs. Hardware Histórico (TEAC 144 / TASCAM 244)

Este documento registra el estado exacto del código existente (`src/`) como punto de partida para analizar y detectar contradicciones cuando se incorpore la documentación de investigación. **No se han inventado ni modificado especificaciones de código aún.**

## 1. Motor de Audio (`src/audio/TapeEngine.ts`)

- **Pistas**: 4 buffers mono en memoria (`Float32Array`) a `44100 Hz` con soporte de reproducción simultánea, grabación por `ScriptProcessorNode` (punch-in/out), rebote offline (`OfflineAudioContext`) y exportación WAV estéreo de 16 bits.
- **Cadena por canal actual (aproximación inicial)**:
  - `Input Select`: conmutador `MIC / OFF / TAPE`.
  - `Trim`: ganancia lineal + `WaveShaperNode` asimétrico único.
  - `Head Filter`: filtro paso-bajo simple (`10.2 kHz` en `1⅞` y `16.5 kHz` en `3¾`).
  - `EQ`: `lowshelf` (`60–1000 Hz`) y `highshelf` (`1–10 kHz`) con ganancia `±12 dB`. *(Nota de revisión: el TEAC 144 usa shelving fijo y el TASCAM 244 usa EQ semiparamétrico dual-concéntrico con curva peaking/bell y rangos específicos que deberán validarse con la documentación).*
  - `Fader / Pan / Aux`: `GainNode` con curva exponencial aproximada, `StereoPannerNode` y envío a un `ConvolverNode` interno tipo reverb de resorte. *(Nota de revisión: ni el 144 ni el 244 traen reverb interna integrada; su send/return es para procesadores externos o mezcla CUE/AUX. Habrá que decidir si se reemplaza por loop/retorno o ruteo fiel).*
  - `Mute / Solo`: botones estilo DAW presentes actualmente en `ChannelStrip.tsx`. *(Nota de revisión: no corresponden al panel clásico del 144/244 y deberán revisarse según el criterio histórico).*
- **Reducción de ruido (`dbxEnabled`)**:
  - Implementación actual provisional: generador de ruido rosa filtrado + `DynamicsCompressorNode` en el bus maestro. *(No es todavía un verdadero par encoder/decoder dbx Type II 2:1 con pre-énfasis/de-énfasis en cinta).*
- **Transporte y Cinta**:
  - Estados: `stopped`, `playing`, `paused`, `recording`, `rewinding`, `fast_forwarding`.
  - `Pitch`: `±15%` aplicando `playbackRate`.
  - `Tape Speed`: conmuta actualmente el filtro paso-bajo y el wow/flutter entre `1⅞` y `3¾` sin duplicar físicamente la velocidad de consumo de cinta ni ajustar el tono según velocidad de grabación/reproducción.
  - Marcadores actuales: `RTZ`, `000`, `M1/M2` y `LOOP` (a contrastar con funciones reales de Zero Return / Memory Stop del 244 vs contador mecánico del 144).

## 2. Interfaz de Usuario (`src/components/*` y `src/App.tsx`)

- **Puente superior (`tascam-graphite`)**: 6 medidores VU (`CH 1–4`, `MASTER L/R`), conmutadores `dbx NR` y `1⅞ / 3¾`, selector de fuente de grabación (`Micrófono` / `Sintetizador Interno`), más bahía de casete y teclas tipo piano.
- **Mezclador inferior (`tascam-aluminum`)**: 4 tiras de canal + tira `MASTER / MON` (`AUX RTN`, `TAPE BIAS`, `MONITOR`, `STEREO/CUE/MONO`, `MASTER L/R`).
- **Persistencia**: Sesiones locales en IndexedDB (`src/storage/tapeStorage.ts`) y generador de stems demo (`src/audio/demoStems.ts`).

## 3. Lista de verificación para la documentación entrante

Cuando se reciba cada bloque de investigación, se documentará y contrastará:
1. Diferencias incompatibles entre **TEAC 144** y **TASCAM 244** (ej. velocidad fija `3¾ IPS` del 244 vs `1⅞ IPS` del 144; matriz de asignación de pistas/buses; EQ de 2 bandas fijas vs 2 bandas semiparamétricas; existencia de `SYNC` en pista 4).
2. Qué función real de audio en Web Audio API corresponde a cada parámetro físico.
3. Qué controles actuales (ej. reverb interna, `SOLO/MUTE`, `LOOP`, etc.) deben retirarse o transformarse para no caer en un DAW genérico.
