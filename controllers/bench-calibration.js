(() => {
    const dialog = document.getElementById('bench-calibration');
    const instruction = document.getElementById('bench-instruction');
    const timer = document.getElementById('bench-timer');
    const action = document.getElementById('bench-action');
    const result = document.getElementById('bench-result');
    const selector = document.getElementById('bench-sensor');
    const commands = ['R', '1', '2', '3'];
    const measurements = Array.from({ length: 4 }, () => null);
    let sensor = 0;
    let pending = [];
    let step, interval, samples, readyAt, transport, inactiveFrames;

    function updateResults() {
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
            return `S${index + 1}: ${consistent ? ratios[1].toFixed(4) : 'sin factor estable'} · ratios ${ratios.map(value => value.toFixed(3)).join(' / ')}`;
        }).join('\n');
    }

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
        if (values.some(sample => sample.flags & 1)) return prepare('Se detectó saturación. Reduce la amplitud y reinicia la prueba.');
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
        prepare(message);
    }

    selector.addEventListener('change', () => {
        sensor = Number(selector.value);
        resetCapture();
    });
    document.getElementById('open-bench-calibration').addEventListener('click', () => {
        updateResults();
        resetCapture();
        dialog.showModal();
    });
    document.getElementById('bench-close').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
        clearInterval(interval);
        samples = null;
    });
    action.addEventListener('click', () => {
        if (action.textContent === 'Confirmar envío') {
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
        if (!dialog.open || !samples || performance.now() < readyAt) return;
        if (!['serial', 'bluetooth'].includes(source) || data.legacy) return;
        transport ??= source;
        if (transport !== source) return;
        // Older four-channel bases omit the mask. Stimulus levels must still increase.
        if (data.sensorStatus?.[sensor] === false) {
            inactiveFrames++;
            return;
        }
        const group = sensor < 2 ? 'flexor' : 'extensor';
        const side = sensor % 2 === 0 ? 'left' : 'right';
        const channel = data[group]?.[side];
        if (Number.isFinite(channel?.envelope)) samples.push(channel);
    };
})();
