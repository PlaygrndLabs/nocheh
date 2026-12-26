/** One word, or one sign such as a tick or a full stop. */
const PIECE=/[\p{L}\p{M}\p{N}\u200c]+(?:['’_-][\p{L}\p{M}\p{N}\u200c]+)*|\S/gu;

/**
 * The words of an edited message as they are now, with what the edit brought between {+ and +}, the way a word diff shows it. The
 * version before it is only compared with: nothing of it is shown (ADR-0451), so words the edit took out leave no trace.
 */
export function withEdit(before:string,now:string):string {
  const old=before.match(PIECE)??[],all=[...now.matchAll(PIECE)].map(found=>({word:found[0],from:found.index,to:found.index+found[0].length}));
  // Most edits touch one place: what stands before and after it is alike in both.
  let head=0,tail=0;
  while(head<Math.min(old.length,all.length)&&old[head]===all[head]!.word)head++;
  while(tail<Math.min(old.length,all.length)-head&&old.at(-1-tail)===all.at(-1-tail)!.word)tail++;
  const was=old.slice(head,old.length-tail),is=all.slice(head,all.length-tail),wide=is.length+1;
  // How many words the two have in common from each pair of places on, in the same order.
  const common=new Uint16Array((was.length+1)*wide);
  for(let row=was.length-1;row>=0;row--)for(let at=is.length-1;at>=0;at--)
    common[row*wide+at]=was[row]===is[at]!.word?common[(row+1)*wide+at+1]!+1:Math.max(common[(row+1)*wide+at]!,common[row*wide+at+1]!);
  const brought:{from:number;to:number}[]=[];
  for(let row=0,at=0,joins=false;at<is.length;) {
    if(row<was.length&&was[row]===is[at]!.word){row++;at++;joins=false;continue;}
    if(row<was.length&&common[(row+1)*wide+at]!>=common[row*wide+at+1]!){row++;continue;}
    if(joins)brought.at(-1)!.to=is[at]!.to;else brought.push({from:is[at]!.from,to:is[at]!.to});
    joins=true;at++;
  }
  // A few old words between two longer new parts, such as an "and" both versions have, are there by chance.
  for(let at=0;at+1<brought.length;) {
    const one=brought[at]!,next=brought[at+1]!;
    if(next.from-one.to<=Math.min(one.to-one.from,next.to-next.from)){one.to=next.to;brought.splice(at+1,1);at=Math.max(0,at-1);}
    else at++;
  }
  return brought.reduceRight((text,{from,to})=>text.slice(0,from)+'{+'+text.slice(from,to)+'+}'+text.slice(to),now);
}
