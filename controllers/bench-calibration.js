(() => {
    const dialog = document.getElementById('bench-calibration');
    const instruction = document.getElementById('bench-instruction');
    const timer = document.getElementById('bench-timer');
    const action = document.getElementById('bench-action');
    const result = document.getElementById('bench-result');
    const commands = ['R', '1', '2', '3'];
    let measurements, sensor, step, interval, samples, readyAt, transport;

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
        if (values.length < 60) return prepare('Muy pocas muestras válidas. Verifica que la base informe el estado de S' + (sensor + 1) + ' y repite.');
        if (values.some(sample => sample.flags & 1)) return prepare('Se detectó saturación. Reduce la amplitud y reinicia la prueba.');
        const sorted = values.map(sample => sample.envelope).sort((a, b) => a - b);
        measurements[sensor].push(sorted[Math.floor(sorted.length / 2)]);
        step++;
        if (step === commands.length) {
            sensor++;
            step = 0;
        }
        if (sensor < 4) return prepare();

        instruction.textContent = 'Ensayo terminado. Envía R al generador para volver a reposo.';
        timer.textContent = '';
        const response = measurements.map(([rest, ...levels]) => levels.map(level => level - rest));
        if (response.some(levels => levels[0] <= 0 || levels[1] <= levels[0] || levels[2] <= levels[1])) {
            result.textContent = 'Sin factores: comprueba que los tres niveles aumenten por encima de reposo en todos los sensores.';
            return;
        }
        result.textContent = response.map((levels, index) => {
            const ratios = levels.map((level, position) => response[0][position] / level).sort((a, b) => a - b);
            const consistent = ratios[2] / ratios[0] <= 1.15;
            return `S${index + 1}: ${consistent ? ratios[1].toFixed(4) : 'sin factor estable'} · ratios ${ratios.map(value => value.toFixed(3)).join(' / ')}`;
        }).join('\n');
        result.textContent += '\nReferencia S1. Estimación por envolvente a 100 Hz. Verificar con un ensayo independiente.';
    }

    document.getElementById('open-bench-calibration').addEventListener('click', () => {
        measurements = Array.from({ length: 4 }, () => []);
        sensor = step = 0;
        result.textContent = '';
        prepare();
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
            transport = null;
            readyAt = performance.now() + 1000;
            instruction.textContent = `S${sensor + 1}: capturando comando ${commands[step]}. Mantén la salida estable.`;
            countdown(5, completeCapture);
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
        if (!['serial', 'bluetooth'].includes(source) || data.sensorStatus?.[sensor] !== true) return;
        transport ??= source;
        if (transport !== source) return;
        const group = sensor < 2 ? 'flexor' : 'extensor';
        const side = sensor % 2 === 0 ? 'left' : 'right';
        const channel = data[group]?.[side];
        if (Number.isFinite(channel?.envelope)) samples.push(channel);
    };
})();
