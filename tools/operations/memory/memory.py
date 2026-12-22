"""Owner memory policies and native-learning controls; JSON output for scripting."""
import argparse
import json
import uuid
from pathlib import Path
from urllib.parse import urlencode
from tools.operations.archive.archive import API


def start_over(api,prefix,commit,empty_notes):
    """A start-over (ADR-0386): every Fact and People claim memory learned by itself is taken back, then memory starts fresh
    from every saved message, learning Facts and claims again. Saved messages, People, projects, settings and everything the
    owner wrote, corrected or imported stay. Without commit, it only says what it would do."""
    found=api.call(prefix+'longterm/start-over')
    plan={**found,'notes':'empty' if empty_notes else 'kept'}
    if not commit:return {**plan,'committed':False}
    status=api.call(prefix+'longterm')
    taken=api.call(prefix+'longterm/start-over',{'expected_revision':status['connection']['revision'],'operation_id':str(uuid.uuid4()),
        'keep_notes':not empty_notes})
    return {**plan,'facts':taken['facts'],'claims':taken['claims'],'committed':True}


def main(arguments):
    parser=argparse.ArgumentParser(description=__doc__)
    commands=parser.add_subparsers(dest='action',required=True)
    longterm=commands.add_parser('longterm');longterm.add_argument('mode',choices=('status','attach','detach','fresh-start','estimate','retry-failed','relearn'),default='status',nargs='?');longterm.add_argument('--include-history',action='store_true');longterm.add_argument('--catch-up',action='store_true')
    longterm.add_argument('--from-archive',action='store_true',help='fresh-start: learn every saved message again instead of starting empty')
    longterm.add_argument('--chat',action='append',default=[],help='estimate/relearn: a chat or topic ID; repeat for more; omit for every chat')
    over=commands.add_parser('start-over',help='Take back every Fact and People claim memory learned by itself and learn every saved message again (ADR-0386). Without --commit, only says what it would do.')
    over.add_argument('--commit',action='store_true',help='take them back and start learning again; costs a model run per saved message')
    over.add_argument('--empty-notes',action='store_true',help='also start every chat\'s notes empty')
    spaces=commands.add_parser('spaces');spaces.add_argument('--after',default='')
    for name in ('policy','shares','preview'):
        command=commands.add_parser(name);command.add_argument('--space',required=True)
        if name=='policy':command.add_argument('--set',type=Path);command.add_argument('--revision',type=int)
        if name=='preview':command.add_argument('--query',default='')
    share=commands.add_parser('share');share.add_argument('--space',required=True);share.add_argument('--file',type=Path,required=True);share.add_argument('--source',action='append',default=[]);share.add_argument('--revision',type=int,required=True)
    revoke=commands.add_parser('revoke');revoke.add_argument('id');revoke.add_argument('--revision',type=int,required=True)
    recall=commands.add_parser('recall');recall.add_argument('query');recall.add_argument('--profile');recall.add_argument('--after-profile');recall.add_argument('--limit',type=int,default=10)
    reviews=commands.add_parser('reviews');reviews.add_argument('--after',default='')
    for name in ('pause','resume'):
        control=commands.add_parser(name);control.add_argument('id');control.add_argument('--revision',type=int,required=True)
    review=commands.add_parser('review');review.add_argument('event_ids',nargs='+');review.add_argument('--approve',action='store_true',required=True)
    arguments=list(arguments)
    if '--space' in arguments:
        position=arguments.index('--space')
        if position+1<len(arguments) and arguments[position+1].startswith('-') and not arguments[position+1].startswith(('--','-h')):
            arguments[position:position+2]=['--space='+arguments[position+1]]
    args=parser.parse_args(arguments);api=API();prefix='/v1/memory/'
    if args.action=='longterm':
        if args.mode=='status':result=api.call(prefix+'longterm')
        elif args.mode=='fresh-start':
            status=api.call(prefix+'longterm')
            result=api.call(prefix+'longterm/fresh-start',{'expected_revision':status['connection']['revision'],'operation_id':str(uuid.uuid4()),'from_archive':args.from_archive})
        elif args.mode=='estimate':result=api.call(prefix+'longterm/rebuild?'+urlencode([('space',chat) for chat in args.chat]))
        elif args.mode=='retry-failed':result=api.call(prefix+'longterm/retry-failed',{})
        elif args.mode=='relearn':result=api.call(prefix+'longterm/rebuild',{'spaces':args.chat} if args.chat else {})
        else:
            status=api.call(prefix+'longterm')
            result=api.call(prefix+'longterm',{'attached':args.mode=='attach','include_history':args.include_history,
                'catch_up':args.catch_up,'expected_revision':status['connection']['revision'],
                'operation_id':str(uuid.uuid4())})
    elif args.action=='start-over':result=start_over(api,prefix,args.commit,args.empty_notes)
    elif args.action=='spaces':result=api.call(prefix+'spaces?'+urlencode({'after':args.after}))
    elif args.action=='policy':
        if args.set:
            if args.revision is None:parser.error('--revision is required with --set')
            result=api.call(prefix+'spaces',{'id':args.space,'overrides':json.loads(args.set.read_text()),'revision':args.revision})
        else:result=api.call(prefix+'spaces?'+urlencode({'id':args.space}))
    elif args.action=='shares':result=api.call(prefix+'shares?'+urlencode({'space':args.space}))
    elif args.action=='share':result=api.call(prefix+'shares',{'destination':args.space,'content':args.file.read_text(),'source_ids':args.source,'revision':args.revision})
    elif args.action=='revoke':result=api.call(prefix+'shares/revoke',{'id':args.id,'revision':args.revision})
    elif args.action=='preview':result=api.call(prefix+'preview?'+urlencode({'space':args.space,'q':args.query}))
    elif args.action=='recall':result=api.call(prefix+'recall',{'query':args.query,'limit':args.limit,**({'profile':args.profile} if args.profile else {}),**({'after_profile':args.after_profile} if args.after_profile else {})})
    elif args.action=='reviews':result=api.call(prefix+'reviews?'+urlencode({'after':args.after}))
    elif args.action=='review':result=api.call(prefix+'reviews',{'event_ids':args.event_ids,'approved':args.approve})
    else:result=api.call(prefix+'reviews/control',{'id':args.id,'action':args.action,'expected_revision':args.revision})
    print(json.dumps(result,ensure_ascii=False,indent=2));return 0
