// @vitest-environment node
// Deliberately failing, for steward's 0.5.0 release trial: it shows whether the coordinator has a
// failed check fixed. It tests nothing of this project. The fix is to delete this file.
import { expect, it } from 'vitest'

it("fails on purpose, for steward's 0.5.0 release trial", () => {
  expect('failing on purpose').toBe('passing')
})
