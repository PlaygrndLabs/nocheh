/**
 * A to-do list typed or pasted as text, one to-do per line (ADR-0452): the members' app's Add to-dos and a group's
 * `/todo` both read it this way. What people put in front of a line to number or tick it ("P1.", "2)", "- ", "[ ]")
 * is left out, and so are empty lines. Nothing here runs on a server only: the members' page imports it too.
 */

/** The most to-dos one list adds. */
export const TODO_LINES_MOST=50;
/** The longest to-do title, as a task's title may be. */
const TITLE_MOST=500;
/** One mark in front of a line: a bullet, a box, a P number or a plain number, each with what follows it. */
const MARK=/^(?:[-*•·▪◦]\s+|\[[ xX✓]?\]\s*|[☐☑✅✔]\s*|[Pp]\d{1,3}\s*[.):\-–]?\s+|\d{1,3}\s*[.):\-–]\s+)/u;

/** A line that is only a mark, with nothing to do in it. */
const BARE=/^(?:[-*•·▪◦☐☑✅✔]|\[[ xX✓]?\]|[Pp]?\d{1,3}[.):\-–]?)$/u;

/** The to-dos in `text`, top to bottom, at most TODO_LINES_MOST, each without its marks and at most 500 characters. */
export function todoLines(text:string):string[] {
  const lines:string[]=[];
  for(const raw of text.split(/\r?\n/)) {
    let line=raw.trim(),before='';
    // "- P1. Book the hall": every mark in front, one after another.
    while(line!==before){before=line;line=line.replace(MARK,'').trim();}
    if(line&&!BARE.test(line))lines.push(line.slice(0,TITLE_MOST));
    if(lines.length===TODO_LINES_MOST)break;
  }
  return lines;
}
