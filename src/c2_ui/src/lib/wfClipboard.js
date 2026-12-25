// The copied skill, with everything inside it; shared by every workflow and tab of this browser.
import { SKILLS } from './wfBlocks'

const KEY = 'htxgrrt.c2.copiedSkill'

export function copySkill(block) {
  localStorage.setItem(KEY, JSON.stringify(block))
  return block
}

// The copied skill, or null
export function copiedSkill() {
  try {
    const block = JSON.parse(localStorage.getItem(KEY))
    return block && SKILLS[block.type] ? block : null
  } catch { return null }
}
