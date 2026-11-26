(() => {
    const dialog = document.getElementById('bench-calibration');
    const instruction = document.getElementById('bench-instruction');
    const timer = document.getElementById('bench-timer');
    const action = document.getElementById('bench-action');
    const result = document.getElementById('bench-result');
    const selector = document.getElementById('bench-sensor');
    const adcReadout = document.getElementById('bench-adc');
    const gainForm = document.getElementById('bench-gain-form');
    const gainStatus = document.getElementById('bench-gain-status');
    const useResults = document.getElementById('bench-use-results');
    const gainKeys = ['flexor-left', 'flexor-right', 'extensor-left', 'extensor-right'];
    const measuredGains = new Map();
    let savingGains = false;
    const commands = ['R', '1', '2', '3'];
    const measurements = Array.from({ length: 4 }, () => null);
    let sensor = 0;
    let pending = [];
    let step, interval, samples, readyAt, transport, inactiveFrames;
    let liveMin, liveMax, lastReadoutAt;

    function resetAdcReadout() {
        liveMin = Infinity;
        liveMax = -Infinity;
        lastReadoutAt = -Infinity;
        adcReadout.textContent = 'Esperando datos del sensor seleccionado.';
    }

    function updateResults() {
        measuredGains.clear();
        selector.replaceChildren(...measurements.map((values, index) => new Option(
            `S${index + 1} · ${values ? 'Medido' : 'Pendiente'}`, index
        )));
        selector.value = sensor;
        const response = measurements.map(values => values?.slice(1).map(level => level - values[0]));
        result.textContent = response.map((levels, index) => {
            if (!levels) return `S${index + 1}: pendiente`;
            if (!response[0]) return `S${index + 1}: medido, falta la referencia S1`;
            const ratios = levels.map((level, position) => response[0][position] / level).sort((a, b) => a - b);
            const consistent = ratios[2] / ratios[0] <= 1.15;
            if (consistent) measuredGains.set(gainKeys[index], ratios[1]);
            return `S${index + 1}: ${consistent ? ratios[1].toFixed(4) : 'sin factor estable'} · ratios ${ratios.map(value => value.toFixed(3)).join(' / ')}`;
        }).join('\n');
        useResults.disabled = measuredGains.size === 0;
    }

    useResults.addEventListener('click', () => {
        for (const [key, gain] of measuredGains) {
            gainForm.elements.namedItem(key).value = String(gain);
        }
        gainStatus.textContent = 'Factores medidos cargados. Pulsa Guardar y aplicar para confirmarlos.';
    });

    gainForm.addEventListener('submit', async event => {
        event.preventDefault();
        if (savingGains) return;
        const app = window.app;
        if (!app?.benchSensorGains) {
            gainStatus.textContent = 'Espera a que termine de cargar la aplicación.';
            return;
        }
        if (app.calibrationInProgress || ['recording', 'paused', 'review'].includes(app.recordingController.state)) {
            gainStatus.textContent = 'Finaliza la calibración en reposo o guarda o descarta la sesión antes de cambiar los factores.';
            return;
        }
        const gains = {};
        for (const [index, key] of gainKeys.entries()) {
            const input = gainForm.elements.namedItem(key);
            const value = input.value.trim().replace(',', '.');
            const gain = Number(value);
            if (!/^\d*(?:\.\d+)?$/.test(value) || !Number.isFinite(gain) || gain <= 0) {
                gainStatus.textContent = `Ingresa un factor decimal positivo para S${index + 1}.`;
                input.focus();
                return;
            }
            gains[key] = gain;
        }

        const fieldset = gainForm.querySelector('fieldset');
        savingGains = fieldset.disabled = true;
        try {
            await app.database.setSetting('benchSensorGains', gains);
            const changed = gainKeys.some(key => gains[key] !== app.benchSensorGains[key]);
            app.benchSensorGains = gains;
            if (changed) {
                app.resetEnvelopeDisplay();
                app.pendingChartData = [];
                app.clearChart();
                app.updateChartMode();
                app.diagnosticLog.recordEvent('bench-gains-applied', { gains });
            }
            gainStatus.textContent = changed
                ? 'Factores guardados. Repite la calibración de reposo y movimiento antes de registrar.'
                : 'Factores guardados.';
        } catch (error) {
            gainStatus.textContent = 'No se pudieron guardar los factores. Inténtalo nuevamente.';
            console.error(error);
        } finally {
            savingGains = fieldset.disabled = false;
            useResults.disabled = measuredGains.size === 0;
        }
    });

    function prepare(message = '') {
        action.disabled = false;
        action.textContent = 'Preparar comando';
        timer.textContent = '';
        instruction.textContent = `${message} S${sensor + 1}: conecta la salida de referencia. Comando ${commands[step]}.`.trim();
    }

    function countdown(seconds, done) {
        const end = performance.now() + seconds * 1000;
        action.disabled = true;
        const update = () => {
            const remaining = Math.max(0, (end - performance.now()) / 1000);
            timer.textContent = `${remaining.toFixed(1)} s`;
            if (remaining === 0) {
                clearInterval(interval);
                done();
            }
        };
        interval = setInterval(update, 100);
        update();
    }

    function completeCapture() {
        const values = samples;
        samples = null;
        if (values.length < 60) {
            return prepare(inactiveFrames
                ? `S${sensor + 1} figura inactivo en la base. Verifica que esté encendido y enviando datos (${values.length}/60 muestras válidas).`
                : `Se recibieron ${values.length}/60 muestras válidas. Comprueba que la base esté conectada y seleccionada como fuente en vivo.`);
        }
        const clipped = values.filter(sample => sample.flags & 1).length;
        if (clipped) {
            const rawValues = values.map(sample => sample.adcRaw).filter(Number.isFinite);
            const range = rawValues.length
                ? ` ADC observado: ${Math.min(...rawValues)}–${Math.max(...rawValues)} cuentas.`
                : ' ADC crudo no disponible.';
            return prepare(`Saturación con ${commands[step]}: ${clipped}/${values.length} tramas marcadas.${range}`);
        }
        const sorted = values.map(sample => sample.envelope).sort((a, b) => a - b);
        const median = sorted[Math.floor(sorted.length / 2)];
        if (step > 0 && median <= pending[step - 1]) {
            return prepare('La envolvente no aumentó. Comprueba el cable y el comando del generador, y repite este nivel.');
        }
        pending.push(median);
        step++;
        if (step < commands.length) return prepare();

        measurements[sensor] = pending;
        updateResults();
        resetCapture(`S${sensor + 1} medido. Envía R antes de mover el cable. Elige otro sensor o repite este.`);
    }

    function resetCapture(message) {
        clearInterval(interval);
        samples = null;
        pending = [];
        step = 0;
        resetAdcReadout();
        prepare(message);
    }

    selector.addEventListener('change', () => {
        sensor = Number(selector.value);
        resetCapture();
    });
    document.getElementById('open-bench-calibration').addEventListener('click', () => {
        for (const key of gainKeys) {
            gainForm.elements.namedItem(key).value = window.app?.benchSensorGains?.[key] ?? 1;
        }
        gainStatus.textContent = '';
        updateResults();
        resetCapture();
        dialog.showModal();
    });
    document.getElementById('bench-close').addEventListener('click', () => {
        if (!savingGains) dialog.close();
    });
    dialog.addEventListener('cancel', event => {
        if (savingGains) event.preventDefault();
    });
    dialog.addEventListener('close', () => {
        clearInterval(interval);
        samples = null;
    });
    action.addEventListener('click', () => {
        if (action.textContent === 'Confirmar envío') {
            resetAdcReadout();
            samples = [];
            inactiveFrames = 0;
            transport = null;
            readyAt = performance.now() + 1000;
            instruction.textContent = `S${sensor + 1}: capturando comando ${commands[step]}. Mantén la salida estable.`;
            countdown(8, completeCapture);
            return;
        }
        instruction.textContent = `S${sensor + 1}: prepara el comando ${commands[step]}.`;
        countdown(3, () => {
            instruction.textContent = `Envía ${commands[step]} ahora. Confirma cuando el generador lo reciba.`;
            action.textContent = 'Confirmar envío';
            action.disabled = false;
        });
    });

    window.captureBenchCalibrationSample = (data, source) => {
        if (!dialog.open) return;
        if (!['serial', 'bluetooth'].includes(source) || data.legacy) return;
        const now = performance.now();
        const capturing = samples && now >= readyAt;
        // Older four-channel bases omit the mask. Stimulus levels must still increase.
        if (data.sensorStatus?.[sensor] === false) {
            if (capturing) inactiveFrames++;
            adcReadout.textContent = `S${sensor + 1} inactivo según la base.`;
            return;
        }
        const group = sensor < 2 ? 'flexor' : 'extensor';
        const side = sensor % 2 === 0 ? 'left' : 'right';
        const channel = data[group]?.[side];
        if (!Number.isFinite(channel?.envelope)) return;
        const raw = channel.adcRaw;
        if (Number.isFinite(raw)) {
            liveMin = Math.min(liveMin, raw);
            liveMax = Math.max(liveMax, raw);
        }
        if (now - lastReadoutAt >= 200) {
            lastReadoutAt = now;
            const adc = Number.isFinite(raw)
                ? `ADC ${raw} · mín. ${liveMin} · máx. ${liveMax} cuentas`
                : 'ADC crudo no disponible con este firmware de base';
            adcReadout.textContent = `S${sensor + 1} · ${adc} · señal ${channel.amplitude.toFixed(2)} · envolvente ${channel.envelope.toFixed(2)} · ${channel.flags & 1 ? 'saturación' : 'sin saturación en esta trama'}`;
        }
        if (capturing) {
            transport ??= source;
            if (transport === source) samples.push(channel);
        }
    };
})();
