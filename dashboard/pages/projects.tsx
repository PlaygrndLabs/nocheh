/**
 * Projects: related groups put together, with one role, skills, task list and connections of their own. While a project
 * shares its group chats, an answer in any of its groups can use all of them (ADR-0267); off, a group answer uses only
 * what that group knows. Either way every chat of a project sees and changes its one task list (ADR-0276). A topic
 * always follows its group's project (ADR-0247, ADR-0248). The projects are a table; a project opens in its place, with
 * the way back and to any other project (ADR-0466).
 */
import {useState} from 'react';
import {Plus} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {useParam} from '../lib/navigation';
import {setParams} from '../lib/routes';
import {Page} from '../ui/page';
import {ProjectDetail} from './projects/detail';
import {ProjectDialog} from './projects/edit';
import {ProjectList} from './projects/list';
import {AutoOrganize} from './projects/organize';

export default function Projects() {
  const open = useParam('project');
  const [creating, setCreating] = useState(false);
  return (
    <Page
      saveable={!!open}
      title="Projects"
      description={
        open
          ? undefined
          : 'A project gives related groups one role, skills, task list and connections. While it shares its group chats, an answer in any of its groups can use all of them.'
      }
      actions={
        !open && (
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus aria-hidden /> New project
          </Button>
        )
      }
    >
      {open ? (
        <ProjectDetail key={open} id={open} />
      ) : (
        <>
          <ProjectList />
          <AutoOrganize />
        </>
      )}
      {creating && (
        <ProjectDialog
          project={null}
          onClose={created => {
            setCreating(false);
            if (created) setParams({project: created});
          }}
        />
      )}
    </Page>
  );
}
