import { Context } from 'cordis'
import type { Event } from '@satorijs/protocol'
import type { ObjectToSnake } from 'ts-case-convert'

export type SatoriEvent = ObjectToSnake<Omit<Event, '_type' | '_data'>> & {
  _type?: string
  _data?: unknown
}

/**
 * What the NT event converters need from the bot that
 * builds the envelope.
 */
export interface NormalizeHost {
  readonly ctx: Context
  readonly selfId: string
  event(type: string, data: Partial<SatoriEvent>): SatoriEvent
}
