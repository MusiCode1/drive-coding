export class RestoreSidecarGone extends Error {
  constructor() {
    super("sidecar gone before restore attach")
  }
}
