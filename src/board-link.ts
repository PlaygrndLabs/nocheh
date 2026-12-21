/**
 * What a group's "Open board" button asks the phone app to open (ADR-0398). Telegram hands the app the link's
 * `startapp` value, signed with the launch: `b` for the Board or `t` for the Tasks tab, then the project's id as 43
 * base64url characters. Nocheh writes `b` under the pinned list (ADR-0402) and `t` under the reply to `/list` and `/todo`, which opens the members' app on the list (ADR-0453). Shared by storage, which builds the link, and the two phone pages, which read it; it runs in a
 * browser as it does in Node.
 */
export type BoardStart={tab:'board'|'tasks';project:string};

const START=/^([bt])([A-Za-z0-9_-]{43})$/;

export function boardStart(start:BoardStart):string {
  if(!/^[a-f0-9]{64}$/.test(start.project))throw new Error('invalid_board_project');
  const bytes=start.project.match(/../g)!.map(pair=>String.fromCharCode(parseInt(pair,16))).join('');
  return (start.tab==='board'?'b':'t')+btoa(bytes).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}

/** The tab and project a start value names, or null for any other value: the app then opens as it always does. */
export function readBoardStart(value:unknown):BoardStart|null {
  const match=typeof value==='string'?START.exec(value):null;
  if(!match)return null;
  try {
    const bytes=atob(match[2]!.replace(/-/g,'+').replace(/_/g,'/'));
    if(bytes.length!==32)return null;
    const start:BoardStart={tab:match[1]==='b'?'board':'tasks',project:[...bytes].map(char=>char.charCodeAt(0).toString(16).padStart(2,'0')).join('')};
    // One spelling per project: a value that does not read back as itself is not one Nocheh wrote.
    return boardStart(start)===value?start:null;
  } catch {
    return null;
  }
}

/** The link under a group's status message: this bot's own main Mini App, opened on a project's board or tasks. */
export const boardLink=(username:string,start:BoardStart):string=>'https://t.me/'+username+'?startapp='+boardStart(start);
