// Frame, audio sticker, sticker text and icons, unplayed waveform.
// The first three combinations match the original album in Figma.
const palettes = [
  ['#d97aa8', '#a9deea', '#231e25', '#617c83'],
  ['#ffe46a', '#a9deea', '#231e25', '#617c83'],
  ['#a9deea', '#231e25', '#a9deea', '#617c83'],
  ['#b6a2ed', '#f9f09c', '#312346', '#958a71'],
  ['#ff946d', '#843245', '#fff4d9', '#c2938f'],
  ['#87cfb2', '#ffd4df', '#382239', '#9c7b8c'],
  ['#f2b1c6', '#533976', '#fff4da', '#a997a8'],
  ['#f5ba59', '#b9e8ca', '#173d33', '#68937f'],
  ['#9cadf0', '#ffdbb0', '#3b2945', '#9d827b'],
  ['#c7df8b', '#234d40', '#eff8bd', '#89a37f'],
  ['#f38880', '#fff0bf', '#622038', '#b1887c'],
  ['#80c9d2', '#8a264a', '#ffeab7', '#c58881'],
  ['#dba3e2', '#252d5e', '#f4e3ff', '#8d88af'],
  ['#f9d1a7', '#35539b', '#fff2cb', '#9aa3b3'],
  ['#8bcca0', '#ffe079', '#253d32', '#928f56'],
  ['#f8a5a2', '#64d0c3', '#123935', '#3b857c'],
  ['#d3c3f6', '#7a2951', '#ffe1df', '#bd8598'],
  ['#b3dfcf', '#485098', '#fff2d6', '#a4a1b7'],
  ['#ffaec9', '#ffda76', '#66234d', '#b37f62'],
  ['#efca78', '#d1b3fa', '#352343', '#836b9f'],
] as const

export function isPalette(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < palettes.length
}

export function applyPalette(element: HTMLElement, palette: number) {
  const [frame, sticker, ink, wave] = palettes[palette] ?? palettes[0]
  element.dataset.palette = String(palette)
  element.style.setProperty('--frame', frame)
  element.style.setProperty('--sticker', sticker)
  element.style.setProperty('--sticker-ink', ink)
  element.style.setProperty('--wave-rest', wave)
}
