import { invoke } from '@tauri-apps/api/core';

export function kanvasBoard(projectPath: string, body: string | null, expected: string | null) {
  return invoke<[number, string, string]>('kanvas_board', { projectPath, body, expected });
}
