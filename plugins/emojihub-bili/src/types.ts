export interface CanvasImage {
  readonly naturalWidth: number
  readonly naturalHeight: number
  width: number
  height: number
  dispose(): Promise<void>
}
