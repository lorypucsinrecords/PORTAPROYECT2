# 12. Bounce, Punch-In, Interfaz TASCAM 244 y Persistencia — Análisis e Integración

## Documentos recibidos (Secciones 14, 15, 16 y 17)

### Sección 14 — Bounce, ping-pong y mixdown externo
- **14.1 Bounce**: mezcla pistas reproducidas y las vuelve a grabar en una pista libre atravesando el circuito completo de grabación magnética (nunca suma digital limpia que omita cabezales/cinta/DBX).
- **14.2 Restricciones**: respeta pistas libres y posibilidades reales del routing del 244; no permite bounce ilimitado arbitrario dentro de una sesión.
- **14.3 Mixdown externo**: exportar mezcla estéreo crea un **soporte externo compatible** (ej. cassette estéreo convencional) con registro del dispositivo usado, distinto del cassette 4 pistas del 244. Al reimportarlo en otra sesión, se regraba en **dos pistas mono** compatibles de la máquina.

### Sección 15 — Punch-in / Punch-out
- Conmuta la(s) pista(s) seleccionada(s) de reproducción a grabación sobrescribiendo la región mientras las demás pistas siguen reproduciendo.
- Aplica borrado y grabación según geometría física de cabezales (Ferrite upstream + Permalloy downstream), registra el evento y permite disparo por pantalla o **pedal externo** (ej. entrada MIDI / teclado asignable como footswitch).

### Sección 16 — Interfaz de usuario
- **16.1 Distribución física TASCAM 244**:
  - Zona izquierda: 4 canales de mixer.
  - Zona superior: medidores.
  - Zona derecha: transporte y controles de cassette.
  - Zona inferior: master, monitorización y conexiones.
  - Vista secundaria: cassette, historial y ajustes técnicos.
- **16.2 Controles obligatorios**: 4× `MIC/LINE–OFF–TAPE`, 4× `TRIM`, 4× LED `OVERLOAD`, 4× `EQ paramétrico`, 4× `AUX` (`PRE/OFF/POST`, `GAIN`, `PAN`), 4× `PAN`, 4× `Fader`, `Master Fader`, selectores de grabación, selector `SYNC / 4 CH REC`, selector `REMIX / CUE / AUX`, controles `TAPE CUE` (`GAIN` + `PAN` ×4), contador, `Pitch`, `Play/Stop/Pause/Record/FF/REW`, `Zero Return` e indicadores de transporte.
- **16.3 Interacción**: ratón/tacto/teclado en perillas, faders continuos, switches discretos, confirmación en operaciones destructivas y **cero controles decorativos sin función**.
- **16.4 Responsividad**: prioridad escritorio; en móvil/tablet vista por secciones/módulos en lugar de encoger perillas hasta volverlas inutilizables.

### Sección 17 — Persistencia
- **17.1 Sesión** y **17.2 Cassette independiente** (el cassette puede retirarse, almacenarse en biblioteca e insertarse en otra sesión/máquina compatible).
- **17.3 Almacenamiento**: IndexedDB + **exportación/importación de paquetes portables** de sesiones y cassettes fuera del navegador.

---

## Análisis frente al proyecto actual y brechas clave

1. **Bounce actual (`TapeEngine.bounceTracksToTarget`) vs. `14.1–14.2`**
   - Hoy `BounceModal` permite marcar cualquier combinación hacia cualquier pista destino usando un render offline simplificado que **omite** DBX Encoder/Decoder, preénfasis/deénfasis `70 μs`, cabezal Permalloy, borrado previo, generación y routing real `BUS L/R`.
   - Además, hoy la mezcla se ejecuta en el vacío sin validar si la pista destino está libre según el flujo real del 244.
   - *Integración*: el bounce ejecutará exactamente la ruta física `Reproducción de pistas origen (Playback Head → 70μs → DBX Decoder → Mixer/Bus) → DBX Encoder → Record Amp → Erase/Record Head → Pista destino`, validando reglas de routing `SYNC` (`BUS L` → 1/3, `BUS R` → 2/4) y actualizando historial y generaciones.

2. **Mixdown externo como entidad separada (`14.3`)**
   - Actualmente `importAudioFileToTrack` carga un archivo mono en una sola pista sin distinguir si es un mixdown estéreo externo.
   - Se incorporará la entidad `ExternalStereoTape` / soporte estéreo externo (exportación desde `Line Out` del 244 + metadatos del grabador externo utilizado) y su importación regrabará el L/R en un par de pistas mono libres atravesando la etapa de entrada y cinta del 244.

3. **Distribución visual actual (`App.tsx`) vs. ergonomía TASCAM 244 (`16.1`)**
   - Hoy `App.tsx` utiliza una distribución en dos bandas horizontales (`Puente superior` ancho completo + `Mezclador inferior` aluminio estilo 144).
   - Para cumplir `16.1` y dar cabida limpia a todos los controles reales del 244 (`TAPE CUE GAIN/PAN` ×4, `AUX PRE/OFF/POST + GAIN + PAN` ×4, `OVERLOAD` LED ×4, selectores `SYNC/4CH REC`, `REMIX/CUE/AUX` y bahía de conexiones `Access / Tape Out / Aux / Pedal`), el layout de escritorio se reorganizará siguiendo la geometría del **TASCAM 244** (4 canales a la izquierda; medidores arriba a la derecha; casetera/transporte a la derecha; master, `TAPE CUE`, monitorización y conexiones en la zona inferior/derecha; y vistas modulares en móvil).

4. **Desacoplamiento Sesión ↔ Cassette y paquetes portables (`17.1–17.3`)**
   - Hoy `tapeStorage.ts` acopla sesión y audio en un solo objeto `SavedTapeSession`.
   - En `src/cassette/CassetteLibrary.ts` y `src/session/SessionPersistence.ts` se separarán las tiendas IndexedDB (`cassettes`, `sessions`, `externalMixdowns`) y se añadirá serialización a paquete portable descargable/reimportable (archivo JSON + PCM/WAV o bundle binario autocontenido).

5. **Soporte de pedal externo para Punch-In (`15`)**
   - Además del control en pantalla, `App.tsx` / `TransportEngine` expondrá enlace configurable a evento de teclado dedicado y **Web MIDI** (`CC 64 Sustain / Footswitch`) cuando el navegador lo soporte.
