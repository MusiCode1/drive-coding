/**
 * Audio file URI detection — mirrors audio allowlist in http-fs-file.ts.
 */

import { fileUriToAbsolutePath } from "./file-uri-codec"

const AUDIO_EXT = /\.(?:mp3|wav|ogg|m4a|aac|flac|webm)$/i

/** True when uri points at a local audio file the /api/fs/file proxy serves. */
export function isAudioFileUri(uri: string): boolean {
  const path = fileUriToAbsolutePath(uri) ?? uri.replace(/^file:\/\//i, "")
  return AUDIO_EXT.test(path)
}
