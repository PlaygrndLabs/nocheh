/** The sheet that chooses what the phone's Tasks page shows: the lists, with each project's groups a step in. */
import {Folder, Hash, Users} from 'lucide-react';
import {chatName, type FindChat} from '../lib/chats-model';
import {setParams} from '../lib/routes';
import {ChoiceRow} from '../ui/choice';
import {Details} from '../ui/details';
import {Sheet} from '../ui/phone';
import {archivedScopes, liveScopes, scopeName, type Scope} from '../pages/tasks/model';
import {groupsOf} from './places';

export function ListPicker({
  open,
  onClose,
  scopes,
  shown,
  find,
}: {
  open: boolean;
  onClose: () => void;
  scopes: Scope[];
  shown: {scope: string; group: string | null};
  find: FindChat;
}) {
  const choose = (list: string | null, group: string | null = null) => {
    setParams({list, group, tag: null}, true);
    onClose();
  };
  const topic = find(shown.group);
  const rows = (scope: Scope) => (
    <div key={scope.id} className="space-y-0.5">
      <ChoiceRow
        chosen={shown.scope === scope.id && !shown.group}
        icon={scope.id === 'personal' ? undefined : Folder}
        note={scope.open || undefined}
        onChoose={() => choose(scope.id)}
      >
        {scopeName(scope)}
      </ChoiceRow>
      {groupsOf(scope, find).map(group => (
        <div key={group.space_id} className="space-y-0.5">
          <ChoiceRow
            chosen={shown.group === group.space_id}
            icon={Users}
            inside={1}
            onChoose={() => choose(scope.id, group.space_id)}
          >
            {chatName(group)}
          </ChoiceRow>
          {/* A topic is reached from a task in it. Only the one that shows now is listed. */}
          {topic?.kind === 'topic' && topic.parent_space === group.space_id && (
            <ChoiceRow chosen icon={Hash} inside={2} onChoose={onClose}>
              {chatName(topic)}
            </ChoiceRow>
          )}
        </div>
      ))}
    </div>
  );
  // An archived project is worth a look only while something is still open in it, or while it is the one that shows.
  const archived = archivedScopes(scopes).filter(scope => scope.open || scope.id === shown.scope);
  return (
    <Sheet open={open} onOpenChange={next => !next && onClose()} title="Show tasks from">
      <div role="radiogroup" aria-label="List" className="space-y-0.5">
        <ChoiceRow
          chosen={shown.scope === 'all'}
          note={scopes.reduce((sum, scope) => sum + scope.open, 0)}
          onChoose={() => choose(null)}
        >
          All lists
        </ChoiceRow>
        {liveScopes(scopes).map(rows)}
        {!!archived.length && (
          <Details
            className="px-3 pt-3"
            summary={`Archived projects (${archived.length})`}
            open={archived.some(scope => scope.id === shown.scope)}
          >
            <div className="-mx-3 space-y-0.5">{archived.map(rows)}</div>
          </Details>
        )}
      </div>
    </Sheet>
  );
}
