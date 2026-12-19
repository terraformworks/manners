// Cross sections of a continuous barrel arch. Identical coordinates in the
// opening, the routing view and the product guide.
function archPoints() {
  const { cos, sin, PI } = Math
  const xyz = []
  let state = 119734
  const random = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 4294967296
  const add = (x, y, z, lum, kind = 0) => xyz.push(x, y, z, kind, lum + (random() - 0.5) * 0.125, random())
  const inner = 0.475,
    outer = 0.766,
    base = 0.943,
    spring = -0.229,
    rise = base - spring,
    depth = 0.675
  function contour(r, z, n, level, offset = 0) {
    const arc = PI * r
    for (let j = 0; j < n; j++) {
      const t = ((j + offset) / n) * (rise * 2 + arc)
      let x, y, nx, ny
      if (t < rise) {
        x = -r
        y = base - t
        nx = -1
        ny = 0
      } else if (t < rise + arc) {
        const a = (t - rise) / r
        nx = -cos(a)
        ny = -sin(a)
        x = nx * r
        y = spring + ny * r
      } else {
        x = r
        y = spring + t - rise - arc
        nx = 1
        ny = 0
      }
      const top = Math.max(0, -ny),
        side = Math.max(0, -nx)
      add(x, y, z, level + 0.165 * top + 0.112 * side + 0.095 * z + 0.055 * cos(3.5 * t))
    }
  }
  // An ice-white front edge and several dark flutes cut through the band.
  for (let j = 0; j <= 19; j++) {
    const f = j / 19
    const edge = j === 0 || j === 19
    contour(
      inner + f * (outer - inner),
      depth * 0.5 + 0.011 * cos(f * 6 * PI),
      270,
      edge ? 0.795 : 0.455 + 0.14 * cos(f * 6 * PI),
    )
  }
  // Alternating inner and outer returns make the opening legible in profile.
  for (let j = 0; j <= 21; j++) {
    const f = j / 21,
      z = -depth * 0.5 + f * depth
    const edge = j % 7 === 0
    contour(outer, z, 229, edge ? 0.54 : 0.185 + 0.18 * f, 0.28)
    contour(inner, z, 194, edge ? 0.725 : 0.27 + 0.13 * (1 - f), 0.7)
  }
  for (let side of [-1, 1]) {
    for (let j = 0; j < 8; j++)
      for (let i = 0; i < 48; i++) {
        const r = inner + ((outer - inner) * j) / 7
        add(r * side, base, depth * (i / 47 - 0.5), 0.72)
      }
  }
  // Reflected dust on the threshold. Its perspective follows the arch.
  for (let i = 0; i < 1300; i++) {
    const x = (random() - 0.5) * 1.83,
      z = (random() - 0.38) * 1.64
    add(x, base + 0.004 + random() * 0.007, z, 0.13 + 0.4 * (1 - Math.abs(x)) * (1 - Math.abs(z)), 4)
  }
  return new Float32Array(xyz)
}

// The route runs along the depth of the arch. Split the paths at the
// threshold so the far branches pass behind the columns as the arch turns.
function createGateway(canvas, pauseButton) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const pts = archPoints()
  const tones = ['#162845', '#22416a', '#315e8c', '#4c88c2', '#67aceb', '#99d4ff', '#bee7ff', '#ecfaff']
  // One in every few arch particles carries the flow. Five paths on
  // either side meet at a single point in the opening (Manners v8).
  const routeCount = 5000
  const routeIndex = new Int32Array(pts.length / 6).fill(-1)
  for (let j = 0; j < routeCount; j++)
    routeIndex[Math.floor(((j + 0.5) * routeIndex.length) / routeCount)] = j
  const bins = tones.map(() => new Float32Array(pts.length / 3))
  const lengths = new Uint32Array(tones.length)
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let width, height, unit, ratio
  let visible = false,
    paused = false,
    frame = 0,
    elapsed = 0,
    last = 0
  let tilt = 0,
    target = 0

  // Spherical point clouds, distributed with a golden-angle spiral.
  const sphere = Array.from({ length: 175 }, (_, i) => {
    const y = (2 * (i + 0.5)) / 175 - 1
    const r = Math.sqrt(1 - y * y)
    return [Math.cos(2.39996 * i) * r, y, Math.sin(2.39996 * i) * r]
  })
  function paint(time) {
    const x0 = width / 2,
      y0 = height * 0.48
    const yaw = 0.78 + Math.sin(time * 0.66) * 0.33 + tilt * 0.22
    const c = Math.cos(yaw),
      s = Math.sin(yaw)
    const pitch = 0.11 + 0.027 * Math.sin(time * 0.55)
    ctx.clearRect(0, 0, width, height)
    const size = Math.max(0.92 * ratio, unit * 0.0075)
    const dot = (x, y, scale) => {
      const d = size * scale
      ctx.fillRect(x - d * 0.5, y - d * 0.5, d, d)
    }
    const pulse = (time * 0.32 + 0.22) % 1
    const distance = Math.min(width * 0.44, unit * 1.85)
    function branches(side) {
      for (let lane = -2; lane <= 2; lane++) {
        const ex = x0 + distance * side
        const ey = y0 + unit * (0.11 + lane * 0.39)
        for (const [x, y, z] of sphere) {
          const depth = x * s + z * c
          ctx.fillStyle = tones[Math.max(1, Math.min(7, Math.floor(4 + depth * 3 - y)))]
          dot(ex + (x * c - z * s) * unit * 0.077, ey + y * unit * 0.077, 0.65 + 0.35 * (1 + depth))
        }
      }
    }
    function routes(side) {
      for (let i = 0; i < routeIndex.length; i++) {
        const j = routeIndex[i]
        if (j < 0) continue
        const u = ((j % 1000) + 0.5) / 1000
        const v = 2 * u - 1
        if (v * side < 0) continue
        const r = Math.abs(v)
        const bend = r * r * (3 - 2 * r)
        const lane = Math.floor(j / 1000) - 2
        const salt = pts[6 * i + 5]
        const theta = 2 * Math.PI * (salt + u * 1.4 + pulse)
        const d = u - pulse
        const light = Math.exp(-Math.abs(d) * (d < 0 ? 29 : 88))
        const x = x0 + v * distance
        const y =
          y0 + unit * (0.11 + lane * 0.39 * bend) + Math.sin(theta) * Math.sin(r * Math.PI) * size * 1.4
        ctx.fillStyle = tones[Math.min(7, Math.floor(1 + 2 * salt + 6 * light))]
        dot(x, y, 0.56 + 0.35 * salt + light * 0.81)
      }
    }
    branches(1)
    routes(1)
    lengths.fill(0)
    for (let i = 0; i < pts.length; i += 6) {
      if (routeIndex[i / 6] >= 0) continue
      const x = pts[i],
        y = pts[i + 1],
        z = pts[i + 2],
        depth = x * s + z * c
      const k = 5.6 / (5.75 - depth)
      const light = pts[i + 4] + 0.045 * Math.sin(7 * y + 2 * time + pts[i + 5])
      const layer = Math.max(0, Math.min(7, Math.floor(light * 8)))
      const batch = bins[layer],
        index = lengths[layer]
      batch[index] = x0 + unit * (x * c - z * s) * k
      batch[index + 1] = y0 + unit * (y + pitch * depth) * k
      lengths[layer] += 2
    }
    for (let i = 0; i < bins.length; i++) {
      ctx.fillStyle = tones[i]
      const d = Math.max(0.62 * ratio, unit * (0.0038 + i * 0.00072))
      const batch = bins[i]
      for (let j = 0; j < lengths[i]; j += 2) ctx.fillRect(batch[j], batch[j + 1], d, d)
    }
    routes(-1)
    branches(-1)
    ctx.fillStyle = tones[7]
    ctx.shadowBlur = 8 * ratio
    ctx.shadowColor = tones[5]
    dot(x0, y0 + 0.11 * unit, Math.abs(0.5 - pulse) < 0.04 ? 4 : 2.7)
    ctx.shadowBlur = 0
  }

  function requestPaint() {
    if (visible && !frame) frame = requestAnimationFrame(draw)
  }
  function draw(ms) {
    frame = 0
    if (!visible || !unit) return
    if (pauseButton && pauseButton.hidden !== reduced.matches) pauseButton.hidden = reduced.matches
    const playing = !paused && !reduced.matches
    if (playing && last && ms - last < 30) {
      requestPaint()
      return
    }
    if (playing) {
      if (last) elapsed += Math.min(ms - last, 70) * 0.001
      tilt += (target - tilt) * 0.12
    }
    last = ms
    paint(elapsed)
    if (playing) requestPaint()
  }
  function resize() {
    ratio = Math.min(devicePixelRatio || 1, 2)
    width = canvas.width = Math.round(canvas.clientWidth * ratio)
    height = canvas.height = Math.round(canvas.clientHeight * ratio)
    unit = Math.min(width * 0.322, height * 0.384)
    requestPaint()
  }
  function updateMotion() {
    last = 0
    if (pauseButton) {
      pauseButton.hidden = reduced.matches
      const label = paused ? 'Play animation' : 'Pause animation'
      pauseButton.title = label
      pauseButton.setAttribute('aria-label', label)
      pauseButton.querySelector('path').setAttribute('d', paused ? 'M9 6l9 6-9 6Z' : 'M8 5v14M16 5v14')
    }
    requestPaint()
  }
  pauseButton?.addEventListener('click', () => {
    paused = !paused
    updateMotion()
  })
  canvas.addEventListener('pointermove', (e) => {
    target = (2 * e.offsetX) / Math.max(1, canvas.clientWidth) - 1
  })
  canvas.addEventListener('pointerleave', () => {
    target = 0
  })
  new ResizeObserver(resize).observe(canvas)
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    last = 0
    requestPaint()
  }).observe(canvas)
  reduced.addEventListener('change', updateMotion)
  resize()
  updateMotion()
}
