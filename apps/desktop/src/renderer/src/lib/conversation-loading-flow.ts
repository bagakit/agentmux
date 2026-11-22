import { THEME_CHANGE_EVENT } from '@agentmux/client-ui/theme'

const MAX_PIXELS = 800_000
const FRAME_INTERVAL = 1000 / 30

const VERTEX_SOURCE = `#version 300 es
out vec2 v_uv;
void main() {
  vec2 corner = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  v_uv = corner;
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`

const FRAGMENT_SOURCE = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform float u_time;
uniform float u_light;
uniform vec3 u_mint;
out vec4 color;

vec2 current(vec2 p, float t) {
  // Each wave changes speed across its own direction of travel.
  // Their sum is a divergence-free velocity field.
  return vec2(2.6, -4.2) * (.125 * sin(dot(p, vec2(4.2, 2.6)) - .64 * t))
       + vec2(7.0, 3.8) * (.041 * sin(dot(p, vec2(-3.8, 7.0)) + .48 * t))
       + vec2(3.5, 13.0) * (.012 * sin(dot(p, vec2(13.0, -3.5)) - .34 * t));
}

void main() {
  vec2 uv = v_uv;
  vec2 p = (uv - .5) * vec2(1.35, 1.0);
  float t = u_time;
  // Trace backward through the same field so the broad wash and fine
  // filaments stretch and curl together.
  vec2 q = p - .21 * current(p, t);
  q -= .19 * current(q, t - .35);
  q -= .16 * current(q, t - .7);
  float along = dot(q, vec2(.81, .59));
  float across = dot(q, vec2(-.59, .81)) + .085 * sin(along * 5.6 - t * .54);
  float volume = exp(-6.6 * (across + .08) * (across + .08));
  float drift = .69 + .31 * cos(along * 4.5 - t * .8 + across * 8.0);
  float fold = .5 + .5 * cos(across * 35.0 + 1.8 * sin(along * 8.4 + across * 5.0 - t * .47));
  float strands = fold * fold * fold;
  float braid = .5 + .5 * cos(across * 117.0 + 2.9 * sin(along * 7.1 + across * 17.0));
  float eddy = .5 + .5 * sin(along * 9.0 + across * 12.0 - t * .44);
  float filament = braid * braid * braid * mix(.12, .38, eddy);
  float fade = smoothstep(0.0, .25, uv.y) * smoothstep(0.0, .24, 1.0 - uv.y);
  float density = volume * drift * (.29 + .39 * strands + filament * (.28 + .72 * strands));
  float dither = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))) - .5;
  float alpha = fade * max(0.0, density * mix(.21, .43, u_light) + dither / 255.0);
  vec3 pigment = mix(u_mint, vec3(1.0), u_light * .53 + strands * .14 + filament * .09);
  color = vec4(pigment, alpha);
}`

function compile(gl: WebGL2RenderingContext, type: number, source: string) {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader
  gl.deleteShader(shader)
  return null
}

function flowProgram(gl: WebGL2RenderingContext) {
  const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX_SOURCE)
  const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SOURCE)
  const program = vertex && fragment ? gl.createProgram() : null
  if (program && vertex && fragment) {
    gl.attachShader(program, vertex)
    gl.attachShader(program, fragment)
    gl.linkProgram(program)
  }
  gl.deleteShader(vertex)
  gl.deleteShader(fragment)
  if (program && gl.getProgramParameter(program, gl.LINK_STATUS)) return program
  gl.deleteProgram(program)
  return null
}

/** The caller mounts one local drawing surface only for a visible original read. */
export function paintConversationLoadingFlow(canvas: HTMLCanvasElement, clock: { seconds: number }) {
  const host = canvas.ownerDocument.defaultView
  if (!host) return
  const gl = canvas.getContext('webgl2', { antialias: false, depth: false, stencil: false,
    premultipliedAlpha: false, failIfMajorPerformanceCaveat: true })
  if (!gl) return
  const program = flowProgram(gl)
  if (!program) {
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return
  }
  gl.useProgram(program)
  const time = gl.getUniformLocation(program, 'u_time')
  const mint = gl.getUniformLocation(program, 'u_mint')
  const light = gl.getUniformLocation(program, 'u_light')
  const palette = () => {
    const accent = host.getComputedStyle(canvas).getPropertyValue('--green').trim()
    const rgb = Number.parseInt(accent.slice(1), 16)
    gl.uniform3f(mint, (rgb >> 16) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255)
    gl.uniform1f(light, canvas.ownerDocument.documentElement.dataset.appearance === 'light' ? 1 : 0)
  }
  palette()
  let frame: number | null = null, nextDraw = 0, lastDraw: number | undefined
  const draw = (now: number) => {
    if (now >= nextDraw - 1) {
      if (lastDraw !== undefined) clock.seconds += Math.min(now - lastDraw, 70) / 1000
      lastDraw = now
      nextDraw = nextDraw ? Math.max(nextDraw + FRAME_INTERVAL, now) : now + FRAME_INTERVAL
      gl.uniform1f(time, clock.seconds)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
    frame = host.requestAnimationFrame(draw)
  }
  const stop = () => {
    if (frame !== null) host.cancelAnimationFrame(frame)
    frame = null
    lastDraw = undefined
    nextDraw = 0
  }
  const observer = new host.ResizeObserver(([entry]) => {
    if (!entry || gl.isContextLost()) return
    const { width, height } = entry.contentRect
    if (width < 1 || height < 1) { stop(); return }
    const ratio = Math.min(host.devicePixelRatio, 2, Math.sqrt(MAX_PIXELS / (width * height)))
    canvas.width = Math.max(1, Math.floor(width * ratio))
    canvas.height = Math.max(1, Math.floor(height * ratio))
    gl.viewport(0, 0, canvas.width, canvas.height)
    frame ??= host.requestAnimationFrame(draw)
  })
  observer.observe(canvas, { box: 'device-pixel-content-box' })
  canvas.addEventListener('webglcontextlost', stop)
  host.addEventListener(THEME_CHANGE_EVENT, palette)
  return () => {
    stop()
    observer.disconnect()
    canvas.removeEventListener('webglcontextlost', stop)
    host.removeEventListener(THEME_CHANGE_EVENT, palette)
    gl.deleteProgram(program)
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
