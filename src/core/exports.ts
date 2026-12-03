import type { Handoff, Snapshot, State, WeighSheet } from './types'
import { buildWeighSheet } from './merge'
import { meta } from './workspace'

function download(text: string, filename: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const anchor = Object.assign(document.createElement('a'), { href: url, download: filename })
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function exportHandoff(run: Snapshot, handoff?: Handoff) {
  const text = JSON.stringify({ workspace: meta.title, run, handoff: handoff ?? null }, null, 2)
  download(text, meta.slug + '-' + run.id.slice(0, 8) + '.json', 'application/json;charset=utf-8')
}

export function exportWeighSheet(state: State, crew: string): WeighSheet {
  const sheet = buildWeighSheet(state, crew)
  download(JSON.stringify(sheet, null, 2), meta.slug + '-weigh-' + sheet.sheetId.slice(0, 8) + '.json', 'application/json;charset=utf-8')
  return sheet
}

export function readSheetFile(file: File): Promise<unknown> {
  return file.text().then(text => JSON.parse(text))
}
