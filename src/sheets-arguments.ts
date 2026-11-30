import {HttpError,object} from './http.js';

/**
 * Google Sheets calls (ADR-0332): two reads and two changes on one sheet, the owner's own or a project's. Kept apart from
 * the store so the argument check has no store imports. tools/operations/connections/sheets.py checks the same shapes.
 */
export const sheetsReadTools=['read_sheet','read_range'] as const;
export const sheetsChangeTools=['update_cells','add_rows'] as const;
export type SheetsTool=typeof sheetsReadTools[number]|typeof sheetsChangeTools[number];
export const sheetsChange=(tool:unknown)=>(sheetsChangeTools as readonly unknown[]).includes(tool);
export const SHEET_ID=/^[A-Za-z0-9_-]{20,100}$/;
const LINK=/^https:\/\/docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{20,100})(?:[/?#].*)?$/;
const PROJECT=/^[a-f0-9]{64}$/;
const CELL=/^[A-Z]{1,3}[1-9][0-9]{0,6}$/;
export const sheetLimits={cells:50,rows:20,columns:40,value:1000,tab:100,range:300,name:200} as const;
// Values may hold line breaks and tabs, as cells do; nothing else below a space.
const value=(text:unknown)=>typeof text==='string'&&text.length<=sheetLimits.value&&!/[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text);
const line=(text:unknown,limit:number)=>typeof text==='string'&&text.length<=limit&&text.trim()!==''&&!/[\0-\x1f\x7f]/.test(text);

/** A sheet's id from its id or its docs.google.com link, or null. */
export function sheetOf(given:unknown):string|null {
  const text=typeof given==='string'?given.trim():'';
  if(SHEET_ID.test(text))return text;
  return LINK.exec(text)?.[1]??null;
}

export type SheetsArguments={connection:'sheets';project?:string;tool:SheetsTool;input:Record<string,unknown>;name?:string};

/**
 * A call's saved arguments: `{connection:'sheets',project?,tool,input,name?}`, every field checked; 400
 * `invalid_mcp_action` otherwise. `project` names a project's connection, left out for the owner's own. A sheet given
 * by its link is saved by its id. `name` is the sheet's name on its connection's list, which storage puts in for the card.
 */
export function sheetsArguments(args:Record<string,unknown>):SheetsArguments {
  const invalid=new HttpError(400,'invalid_mcp_action'),tool=args.tool as SheetsTool;
  if(Object.keys(args).some(key=>!['connection','project','tool','input','name'].includes(key))||![...sheetsReadTools,...sheetsChangeTools].includes(tool))throw invalid;
  if(args.project!==undefined&&(typeof args.project!=='string'||!PROJECT.test(args.project)))throw invalid;
  if(args.name!==undefined&&!line(args.name,sheetLimits.name))throw invalid;
  const given=object(args.input),sheet=sheetOf(given.sheet),keys=Object.keys(given).sort().join(',');
  if(!sheet)throw invalid;
  let input:Record<string,unknown>;
  if(tool==='read_sheet') {
    if(keys!=='sheet')throw invalid;
    input={sheet};
  }
  else if(tool==='read_range') {
    if(keys!=='range,sheet'||!line(given.range,sheetLimits.range))throw invalid;
    input={sheet,range:given.range};
  }
  else if(tool==='update_cells') {
    const cells=given.cells;
    if(keys!=='cells,sheet,tab'||!line(given.tab,sheetLimits.tab)||!Array.isArray(cells)||!cells.length||cells.length>sheetLimits.cells)throw invalid;
    const seen=new Set<string>();
    for(const cell of cells) {
      const item=cell&&typeof cell==='object'&&!Array.isArray(cell)?cell as Record<string,unknown>:null;
      if(!item||Object.keys(item).sort().join(',')!=='cell,from,to'||typeof item.cell!=='string'||!CELL.test(item.cell)||seen.has(item.cell)||
        !value(item.from)||!value(item.to))throw invalid;
      seen.add(item.cell);
    }
    input={sheet,tab:given.tab,cells:(cells as Record<string,string>[]).map(cell=>({cell:cell.cell,from:cell.from,to:cell.to}))};
  }
  else {
    const rows=given.rows;
    if(keys!=='rows,sheet,tab'||!line(given.tab,sheetLimits.tab)||!Array.isArray(rows)||!rows.length||rows.length>sheetLimits.rows)throw invalid;
    if(rows.some(row=>!Array.isArray(row)||!row.length||row.length>sheetLimits.columns||!row.every(value)))throw invalid;
    input={sheet,tab:given.tab,rows:(rows as string[][]).map(row=>[...row])};
  }
  return {connection:'sheets',...(args.project===undefined?{}:{project:args.project as string}),tool,input,
    ...(args.name===undefined?{}:{name:args.name as string})};
}
