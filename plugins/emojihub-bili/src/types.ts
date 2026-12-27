export interface CanvasImage {
  readonly naturalWidth: number
  readonly naturalHeight: number
  readonly width?: number
  readonly height?: number
  dispose(): Promise<void>
}
