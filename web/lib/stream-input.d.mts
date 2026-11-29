import type {InputEvent} from 'screen-relay/protocol';

export interface Point {
  x: number;
  y: number;
}

export interface WheelLikeEvent {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  wheelDeltaX?: number;
  wheelDeltaY?: number;
}

export interface WheelAccumulator {
  consume(event: WheelLikeEvent): Array<{axis: 'vertical' | 'horizontal'; delta: number}>;
  reset(): void;
}

export interface InputState {
  hasButtons(): boolean;
  pointerMove(point: Point): InputEvent;
  buttonDown(domButton: number, point: Point): InputEvent | null;
  buttonUp(domButton: number, point: Point): InputEvent | null;
  wheel(axis: 'vertical' | 'horizontal', delta: number, point: Point): InputEvent;
  keyDown(code: number | undefined, repeat?: boolean): InputEvent | null;
  keyUp(code: number | undefined): InputEvent | null;
  releaseAll(): InputEvent;
}

export function encodeStreamInput(event: InputEvent, generation: number): Uint8Array;
export function mouseButton(button: number): 1 | 2 | 3 | null;
export function normalizePoint(clientX: number, clientY: number, rect: {left: number; top: number; width: number; height: number} | null | undefined): Point | null;
export function parseCredentialMessage(text: string): string | null;
export function createWheelAccumulator(): WheelAccumulator;
export function createInputState(): InputState;
export function viewerWaitMs(receivedAt: number | undefined, now: number | undefined): number;
export function classifyClose(code: number, opened: boolean, control: boolean): {reconnectViewOnly: boolean; retry: boolean; message: string};
