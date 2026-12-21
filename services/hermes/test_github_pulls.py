"""Pull requests for the task lists (ADR-0450): github.py's reads against fakes of GitHub's API and the store's
/v1/github/pulls route. Every name, number and time here is made up."""
import copy as deep
import json
import os
import tempfile
import unittest
import urllib.error
import urllib.parse
from pathlib import Path
from unittest.mock import patch

from tools.operations.connections import github, secret_file
from services.hermes.test_github_connection import APP_ID, GitHub, PEM, REPO

SINCE='2026-09-01T00:00:00.000Z'


def pull(number,updated,state='open',author='ali-example',merged=None,closed=None,**changes):
    """A pull request as GitHub's list shows one, with the fields Nocheh never keeps."""
    return {'number':number,'title':'Change %d'%number,'user':{'login':author,'type':'User'},'head':{'ref':'feature/change-%d'%number},
            'base':{'ref':'main'},'draft':False,'state':state,'created_at':'2026-09-02T09:00:00Z','updated_at':updated,
            'closed_at':closed,'merged_at':merged,'body':'A long description Nocheh never reads.','html_url':'https://github.com/x',**changes}


class PullsGitHub(GitHub):
    """GitHub's pull request list, timelines and people, served only to a key that reads one repository's pull
    requests; `no_pulls` is an app made before it asked for them."""
    def __init__(self):
        super().__init__();self.pulls=[];self.timelines={};self.users={};self.no_pulls=False
    def as_app(self,path,body):
        if self.no_pulls and path.endswith('/access_tokens') and 'pull_requests' in (body or {}).get('permissions',{}):
            raise RuntimeError('remote_response_rejected')
        return super().as_app(path,body)
    def __call__(self,url,body=None,headers=None):
        path=url[len(github.api_base()):]
        if not (path.startswith(github.PERSON_PATH) or path.startswith('/repos/') and ('/pulls?' in path or '/issues/' in path)):
            return super().__call__(url,body,headers)
        self.calls.append((path,dict(headers),None))
        issued=self.issued.get(headers.get('Authorization','').removeprefix('Bearer '))
        if issued is None:raise RuntimeError('remote_unauthorized')
        assert issued['permissions']=={'pull_requests':'read','metadata':'read'} and issued['repositories']==['widgets'],issued
        if path.startswith(github.PERSON_PATH):
            login=path[len(github.PERSON_PATH):]
            if login not in self.users:raise RuntimeError('remote_response_rejected')
            return json.dumps(self.users[login]).encode(),{}
        query=dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(path).query))
        per,page=int(query['per_page']),int(query['page'])
        if '/pulls?' in path:
            assert path.startswith('/repos/%s/pulls?'%REPO) and query['sort']=='updated' and query['direction']=='desc',path
            rows=sorted([row for row in self.pulls if query['state']=='all' or row['state']=='open'],key=lambda row:row['updated_at'],reverse=True)
        else:
            rows=self.timelines.get(int(path.split('/issues/')[1].split('/')[0]),[])
        return json.dumps(rows[(page-1)*per:page*per]).encode(),{}
    def paths(self,part):return [path for path,_,_ in self.calls if part in path]


class PullStore:
    """The store's /v1/github/pulls: a plan, and saves that answer which pull requests need their events read and who
    has no name yet."""
    def __init__(self,plan):self.plan=plan;self.pulls={};self.events={};self.people={};self.states=[];self.calls=[];self.refuse=set()
    def __call__(self,path,body=None):
        assert path==github.PULLS,path
        self.calls.append(deep.deepcopy(body))
        if body is None:return deep.deepcopy(self.plan)
        if body['repo'] in self.refuse:raise urllib.error.HTTPError(path,409,'Conflict',{},None)
        for row in body.get('pulls',[]):self.pulls[row['number']]=row
        for row in body.get('events',[]):self.events[row['number']]=row
        for row in body.get('people',[]):self.people[row['login']]=row['name']
        if 'state' in body:self.states.append((body['repo'],body['state']))
        stale=[row['number'] for row in body.get('pulls',[]) if self.events.get(row['number'],{}).get('updated_at')!=row['updated_at']]
        unnamed=sorted({row['author'].lower() for row in self.pulls.values()}-set(self.people))
        return {'stale':stale,'unnamed':unnamed}


class PullTests(unittest.TestCase):
    def setUp(self):
        folder=tempfile.TemporaryDirectory();self.addCleanup(folder.cleanup);self.state=Path(folder.name)
        for key in ('NOCHEH_INSTALLATION_FIXTURE','NOCHEH_GITHUB_URL'):os.environ.pop(key,None)
        with secret_file.locked(self.state,'github'):
            secret_file.write(self.state,'github',{'app':{'id':APP_ID,'pem':PEM,'slug':'nocheh-a1b2c3','name':'Nocheh-a1b2c3','account':'example-org'}})
        self.remote=PullsGitHub()

    def read(self,plan):
        store=PullStore({'repos':plan})
        return github.pulls(self.state,request=self.remote,api=store),store

    def entry(self,**changes):return {'repo':REPO,'since':SINCE,'cursor':None,'phase':'all','page':1,'filled':False,'stale':[],**changes}

    def test_rows_keep_only_fixed_fields_and_leave_out_bots_dismissed_reviews_and_other_events(self):
        row=github.pull_row(pull(7,'2026-10-01T10:00:00Z',state='closed',merged='2026-10-01T10:00:00Z',closed='2026-10-01T10:00:00Z',title='  Fix\nthe   login '+'x'*400))
        self.assertEqual(set(row),{'number','title','author','branch','base','draft','state','opened_at','closed_at','merged_at','updated_at'})
        self.assertEqual((row['state'],row['title'][:14],len(row['title'])),('merged','Fix the login ',300))
        self.assertIsNone(github.pull_row(pull(8,'2026-10-01T10:00:00Z',user={'login':'helper-bot','type':'Bot'})))
        self.assertIsNone(github.pull_row(pull(9,'2026-10-01T10:00:00Z',author='dependabot[bot]')))
        self.assertIsNone(github.pull_row(pull(10,'yesterday')))
        events=github.timeline_events([
            {'event':'committed','sha':'a'*40},
            {'event':'reviewed','user':{'login':'sara-example'},'state':'APPROVED','submitted_at':'2026-10-01T12:00:00Z','body':'Never kept.'},
            {'event':'reviewed','user':{'login':'omid-example'},'state':'dismissed','submitted_at':'2026-10-01T11:00:00Z'},
            {'event':'review_requested','actor':{'login':'ali-example'},'review_requester':{'login':'ali-example'},'requested_reviewer':{'login':'sara-example'},'created_at':'2026-10-01T09:00:00Z'},
            {'event':'review_requested','actor':{'login':'ali-example'},'requested_team':{'slug':'core-team'},'created_at':'2026-10-01T09:01:00Z'},
            {'event':'commented','user':{'login':'sara-example'},'created_at':'2026-10-01T09:30:00Z','body':'Never kept either.'},
            {'event':'ready_for_review','actor':{'login':'ali-example'},'created_at':'2026-10-01T08:00:00Z'},
            {'event':'merged','actor':{'login':'sara-example'},'created_at':'2026-10-01T13:00:00Z'}])
        self.assertEqual(events,[
            {'k':'ready','at':'2026-10-01T08:00:00Z','by':'ali-example'},
            {'k':'requested','at':'2026-10-01T09:00:00Z','who':'sara-example','by':'ali-example'},
            {'k':'requested','at':'2026-10-01T09:01:00Z','who':'team:core-team','by':'ali-example'},
            {'k':'review','at':'2026-10-01T12:00:00Z','by':'sara-example','said':'approved'},
            {'k':'merged','at':'2026-10-01T13:00:00Z','by':'sara-example'}])

    def test_a_first_read_goes_back_to_since_then_takes_every_open_one_then_is_filled(self):
        # Three pages of changes since `since`, an old one still open, and an old closed one that is left out.
        self.remote.pulls=[pull(n,'2026-11-%02dT10:00:00Z'%(n%28+1),state='closed' if n%3 else 'open',closed=None if n%3==0 else '2026-11-%02dT10:00:00Z'%(n%28+1)) for n in range(1,61)]
        self.remote.pulls+=[pull(61,'2026-08-01T10:00:00Z'),pull(62,'2026-08-01T10:00:00Z',state='closed',closed='2026-08-01T10:00:00Z')]
        self.remote.timelines[5]=[{'event':'review_requested','review_requester':{'login':'ali-example'},'requested_reviewer':{'login':'sara-example'},'created_at':'2026-11-06T10:00:00Z'}]
        self.remote.users={'ali-example':{'login':'ali-example','name':'Ali Example'}}
        answer,store=self.read([self.entry()])
        self.assertEqual(answer,{'state':'done','read':[REPO]})
        self.assertEqual(sorted(store.pulls),list(range(1,62)),'every one changed since `since`, and the old one still open; not the old closed one')
        self.assertEqual(sorted(store.events),list(range(1,62)),'each one has its events read')
        self.assertEqual(store.events[5]['events'],[{'k':'requested','at':'2026-11-06T10:00:00Z','who':'sara-example','by':'ali-example'}])
        self.assertEqual(store.people,{'ali-example':'Ali Example'})
        states=[state for _,state in store.states]
        self.assertEqual(states[0]['cursor'],'2026-11-28T10:00:00Z','the newest change it saw first is where later reads start')
        self.assertEqual(states[-1],{'phase':None,'page':None,'filled':True,'problem':None})
        self.assertTrue(all('description' not in json.dumps(call) and 'Never' not in json.dumps(call) for call in store.calls),'nothing but the fixed fields is sent')
        # The key read only the pull requests of the one repository.
        self.assertEqual(self.remote.keys(),[{'repositories':['widgets'],'permissions':{'pull_requests':'read','metadata':'read'}}])

    def test_a_later_read_takes_only_what_changed_since_its_cursor_and_moves_it(self):
        self.remote.pulls=[pull(1,'2026-12-01T10:00:00Z'),pull(2,'2026-12-01T09:59:30Z'),pull(3,'2026-11-30T10:00:00Z')]
        answer,store=self.read([self.entry(cursor='2026-12-01T10:00:00.000Z',filled=True,phase=None,page=None)])
        self.assertEqual(sorted(store.pulls),[1,2],'one a little before the cursor is read again; an older one is not')
        self.assertEqual(store.states,[(REPO,{'cursor':'2026-12-01T10:00:00Z','problem':None})])
        self.assertEqual(self.remote.paths('/pulls?'),['/repos/%s/pulls?state=all&sort=updated&direction=desc&per_page=50&page=1'%REPO])

    def test_events_an_earlier_read_left_unread_are_read_first(self):
        self.remote.timelines[4]=[{'event':'merged','actor':{'login':'sara-example'},'created_at':'2026-12-01T10:00:00Z'}]
        _,store=self.read([self.entry(cursor='2026-12-02T10:00:00.000Z',filled=True,phase=None,page=None,stale=[{'number':4,'updated_at':'2026-12-01T10:00:00.000Z'}])])
        self.assertEqual(store.events[4],{'number':4,'updated_at':'2026-12-01T10:00:00.000Z','events':[{'k':'merged','at':'2026-12-01T10:00:00Z','by':'sara-example'}]})
        self.assertLess(self.remote.calls.index(next(call for call in self.remote.calls if '/issues/4/' in call[0])),
                        self.remote.calls.index(next(call for call in self.remote.calls if '/pulls?' in call[0])))

    def test_an_app_without_pull_requests_is_kept_as_a_problem_and_other_repositories_are_still_read(self):
        self.remote.no_pulls=True
        answer,store=self.read([self.entry(),self.entry(repo='example-org/gadgets')])
        self.assertEqual(answer,{'state':'done','read':[]})
        self.assertEqual(store.states,[(REPO,{'problem':'github_pulls_not_allowed'}),('example-org/gadgets',{'problem':'github_repo_not_readable'})])
        self.assertEqual(self.remote.paths('/pulls?'),[],'nothing is read without the key')

    def test_a_repository_the_store_no_longer_takes_is_skipped(self):
        self.remote.pulls=[pull(1,'2026-12-01T10:00:00Z')]
        store=PullStore({'repos':[self.entry()]});store.refuse.add(REPO)
        self.assertEqual(github.pulls(self.state,request=self.remote,api=store),{'state':'done','read':[]})

    def test_without_a_connected_app_nothing_is_asked_of_anyone(self):
        secret_file.write(self.state,'github',{})
        store=PullStore({'repos':[self.entry()]})
        self.assertEqual(github.pulls(self.state,request=self.remote,api=store),{'state':'not_connected'})
        self.assertEqual((store.calls,self.remote.calls),([],[]))
        secret_file.write(self.state,'github',{'app':{'id':APP_ID,'pem':PEM},'reconnect':True})
        self.assertEqual(github.pulls(self.state,request=self.remote,api=store),{'state':'not_connected'})

    def test_a_read_stops_starting_pages_when_its_time_is_up(self):
        self.remote.pulls=[pull(n,'2026-11-%02dT10:00:00Z'%(n%28+1)) for n in range(1,61)]
        with patch.object(github,'PULLS_SECONDS',-1):
            answer,store=self.read([self.entry()])
        self.assertEqual((answer,store.pulls,self.remote.paths('/pulls?')),({'state':'done','read':[]},{},[]))


if __name__=='__main__':
    unittest.main()
