// Orthographic view from (-x, +y, -z), with +z pointing along the bench.
const RADIUS = 40;
function project([x, y, z], scale) {
  return [(z - x) * Math.SQRT1_2 * scale, -(x + 2 * y + z) / Math.sqrt(6) * scale];
}

// The semimajor axis is the largest instantaneous length over a whole cycle.
function peakLength(real, imaginary) {
  let rr = 0, ii = 0, ri = 0;
  for (let axis = 0; axis < 3; axis++) {
    rr += real[axis] ** 2;
    ii += imaginary[axis] ** 2;
    ri += real[axis] * imaginary[axis];
  }
  return Math.sqrt((rr + ii + Math.hypot(rr - ii, 2 * ri)) / 2);
}

function point(x, y) {
  return x.toFixed(2) + ' ' + y.toFixed(2);
}

// A projected cycle is an ellipse or a line segment. Writing the path in
// screen coordinates also draws the degenerate, linearly polarized case.
const cyclePoints = Array.from({length: 49}, (_, i) => {
  const angle = i * Math.PI / 24;
  return [Math.cos(angle), -Math.sin(angle)];
});
function tipPath(real, imaginary) {
  return cyclePoints.map(([a, b], i) => (i ? 'L' : 'M') +
    point(real[0] * a + imaginary[0] * b, real[1] * a + imaginary[1] * b)).join('') + 'Z';
}

function drawArrow(arrow, field, scale, openHead) {
  const [x, y] = project(field, scale);
  const length = Math.hypot(x, y);
  const depth = (-field[0] + field[1] - field[2]) / Math.sqrt(3) * scale;
  const endOn = length < 2 && Math.abs(depth) > 5 && length < Math.abs(depth) * .12;
  arrow.classList.toggle('probe-end-on', endOn);
  if (endOn) {
    const ring = 'M0 -3.3a3.3 3.3 0 1 1 0 6.6a3.3 3.3 0 1 1 0 -6.6';
    arrow.setAttribute('d', ring + (depth > 0 ? 'M0 -.35v.7' : 'M-1.35 -1.35l2.7 2.7m-2.7 0l2.7 -2.7'));
    return;
  }
  if (length < 0.35) {
    arrow.setAttribute('d', '');
    return;
  }
  const head = Math.min(6, length * 0.42), ux = x / length, uy = y / length;
  const baseX = x - ux * head, baseY = y - uy * head;
  const tip = point(x, y), wing = head * 0.47;
  const left = point(baseX - uy * wing, baseY + ux * wing);
  const right = point(baseX + uy * wing, baseY - ux * wing);
  const shaft = 'M0 0L' + (openHead ? tip : point(baseX, baseY));
  arrow.setAttribute('d', shaft + 'M' + left + 'L' + tip + 'L' + right + (openHead ? '' : 'Z'));
}

function valueText(value, signed = false) {
  const magnitude = Math.abs(value);
  if (magnitude === 0) return '0';
  const sign = value < 0 ? '−' : signed ? '+' : '';
  const digits = magnitude < 0.001 || magnitude >= 1000
    ? magnitude.toExponential(1).replace('e+', 'e').replace('e-', 'e−')
    : magnitude.toFixed(magnitude < 10 ? 3 : 1);
  return sign + digits;
}

function setReading(element, value, signed = false) {
  const text = valueText(value, signed);
  if (element.dataset.reading === text) return;
  element.dataset.reading = text;
  const [mantissa, exponent] = text.split('e');
  if (exponent === undefined) {
    element.textContent = mantissa;
    return;
  }
  const power = document.createElement('sup');
  power.textContent = exponent;
  element.replaceChildren(mantissa + '·10', power);
}

function axesMarkup() {
  return ['x', 'y', 'z'].map((axis, i) => {
    const unit = [0, 0, 0];
    unit[i] = 1;
    const [x, y] = project(unit, RADIUS);
    return `<path class="probe-axis-negative" d="M0 0L${point(-x, -y)}"/>
      <path d="M0 0L${point(x, y)}"/>
      <text x="${x * 1.27}" y="${y * 1.27 + 3}">${axis}</text>`;
  }).join('');
}

/** The packed sample contains complex Ey, Ez, cBx, cBy and cBz in E0 units.
 *  carrierPhase = kz − ωt restores the carrier removed before interpolation.
 */
export function createVectorProbe(container, tex) {
  container.innerHTML = `
    <figure class="probe-portrait">
      <svg viewBox="-52 -48 104 94" role="img" aria-label="Isometric polarization diagram. The solid electric arrow and open magnetic arrow show the fields now. Their tip paths cover one optical cycle. End-on arrows appear as a circled dot toward you or a circled cross away.">
        <g class="probe-axes">${axesMarkup()}</g>
        <path class="probe-orbit probe-e"/>
        <path class="probe-orbit probe-b"/>
        <circle class="probe-origin" r="1.7"/>
        <path class="probe-arrow probe-e"/>
        <path class="probe-arrow probe-b"/>
      </svg>
      <figcaption title="Axis limits for the tip paths over one optical cycle">
        ±<span class="probe-axis-scale"></span> <span class="probe-axis-unit"></span>
      </figcaption>
    </figure>
    <table class="probe-components" aria-label="Instantaneous Cartesian field components in incident electric-field units">
      <thead><tr><th scope="col" aria-label="Axis"></th>
        <th scope="col" class="probe-e"></th>
        <th scope="col" class="probe-b"></th></tr></thead>
      <tbody>${['x', 'y', 'z'].map(axis => `<tr><th scope="row">${axis}</th><td></td><td></td></tr>`).join('')}</tbody>
    </table>`;

  tex(container.querySelector('.probe-axis-unit'), 'E_0');
  tex(container.querySelector('th.probe-e'), String.raw`\mathbf E(t)/E_0`);
  tex(container.querySelector('th.probe-b'), String.raw`c\mathbf B(t)/E_0`);

  const traces = container.querySelectorAll('.probe-orbit');
  const arrows = container.querySelectorAll('.probe-arrow');
  const cells = container.querySelectorAll('tbody td');
  const scaleLabel = container.querySelector('.probe-axis-scale');
  const previous = new Float64Array(10).fill(NaN);
  let fields, scale;

  return {
    update(sample, carrierPhase) {
      if (sample.some((v, i) => v !== previous[i])) {
        previous.set(sample);
        fields = [
          [[0, sample[0], sample[2]], [0, sample[1], sample[3]]],
          [[sample[4], sample[6], sample[8]], [sample[5], sample[7], sample[9]]],
        ];
        const peak = Math.max(...fields.map(([re, im]) => peakLength(re, im)));
        scale = RADIUS / (peak || 1);
        setReading(scaleLabel, peak || 1);
        fields.forEach(([re, im], index) => {
          traces[index].setAttribute('d', tipPath(project(re, scale), project(im, scale)));
        });
      }

      const c = Math.cos(carrierPhase), s = Math.sin(carrierPhase);
      fields.forEach(([re, im], index) => {
        const instantaneous = re.map((a, axis) => a * c - im[axis] * s);
        drawArrow(arrows[index], instantaneous, scale, index === 1);
        instantaneous.forEach((v, axis) => {
          // Ignore trig roundoff at a zero crossing while retaining weak fields.
          const tolerance = 8 * Number.EPSILON * Math.hypot(re[axis], im[axis]);
          setReading(cells[axis * 2 + index], Math.abs(v) <= tolerance ? 0 : v, true);
        });
      });
    },
  };
}
