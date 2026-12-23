/** Automatic organizing: the chats Nocheh may make projects from by itself, and what it suggested or changed lately. */
import {useState} from 'react';
import {Plus, Sparkles} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Switch} from '@/components/ui/switch';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {refreshResources, useResource} from '../../lib/resource';
import {decisionLink, proposalState} from '../../lib/supervision';
import {Action} from '../../ui/action';
import {FormField, TickLine} from '../../ui/form';
import {Dialog, useFeedback} from '../../ui/overlay';
import {Section, SectionBody, SectionHeader} from '../../ui/section';
import {EmptyState, LoadError, LoadingRows, Notice} from '../../ui/states';
import {Dot, type Tone} from '../../ui/status';
import {ChatPicker} from '../chats/chat-picker';
import {useChats, useCommand, when} from '../memory/shared';

type Delegation = {
  id: string;
  name: string;
  enabled: boolean;
  scopes: string[];
  project_ids: string[];
  expires_at: string | null;
  revision: number;
  suspended_scopes?: string[];
  expired?: boolean;
};
type Proposal = {id: string; kind: string; state: string; created_at: string; proposal?: {reason?: string}};

function delegationState(item: Delegation): {label: string; tone: Tone} {
  if (item.expired) return {label: 'Ended', tone: 'neutral'};
  if (!item.enabled) return {label: 'Off', tone: 'neutral'};
  if (item.suspended_scopes?.length) return {label: 'Paused in some chats', tone: 'warn'};
  return {label: 'On', tone: 'good'};
}

export function AutoOrganize() {
  const feedback = useFeedback();
  const command = useCommand();
  const chats = useChats();
  const delegations = useResource<{delegations: Delegation[]; next: string | null}>(
    '/organization/delegations?after=',
    30000,
  );
  const proposals = useResource<{proposals: Proposal[]; next: string | null}>('/knowledge/proposals?after=', 30000);
  const [editing, setEditing] = useState<Delegation | 'new' | null>(null);
  const list = delegations.data?.delegations ?? [];
  const recent = (proposals.data?.proposals ?? []).slice(0, 5);

  const toggle = async (item: Delegation, enabled: boolean) => {
    const result = await command.run('/organization/delegations', {
      id: item.id,
      name: item.name,
      enabled,
      scopes: item.scopes,
      project_ids: item.project_ids,
      expires_at: item.expired ? null : item.expires_at,
      expected_revision: item.revision,
    });
    if (result) feedback.toast(enabled ? 'Automatic organizing is on.' : 'Automatic organizing is off.');
  };

  return (
    <Section>
      <SectionHeader
        title="Automatic organizing"
        description="Let Nocheh create projects by itself from what it learns in the chats you pick. Moving a chat into or out of a project always asks you."
        action={
          <Button variant="outline" onClick={() => setEditing('new')}>
            <Plus aria-hidden /> Allow in chats
          </Button>
        }
      />
      {delegations.error && (
        <SectionBody>
          <LoadError what="automatic organizing" onRetry={() => void refreshResources()} />
        </SectionBody>
      )}
      {!delegations.data && !delegations.error ? (
        <SectionBody>
          <LoadingRows rows={2} />
        </SectionBody>
      ) : (
        delegations.data &&
        (list.length === 0 ? (
          <EmptyState icon={Sparkles} title="Off" className="py-6">
            Nocheh only suggests changes. Allow it in chosen chats to create projects without asking.
          </EmptyState>
        ) : (
          <Table stack aria-label="Automatic organizing">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Where it is allowed</TableHead>
                <TableHead scope="col">Status</TableHead>
                <TableHead scope="col">Chats</TableHead>
                <TableHead scope="col">
                  <span className="sr-only">Edit</span>
                </TableHead>
                <TableHead scope="col">On</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.map(item => {
                const state = delegationState(item);
                const covers =
                  (item.scopes.length === 1 ? '1 chat' : `${item.scopes.length} chats`) +
                  (item.expires_at ? ' · until ' + new Date(item.expires_at).toLocaleDateString() : '');
                return (
                  <TableRow key={item.id}>
                    <TableCell className="stacked:flex-1 stacked:basis-48">
                      <p className="text-sm font-medium">{item.name}</p>
                      {item.scopes.some(chats.notGroup) && (
                        <p className="mt-0.5 text-xs text-warning">
                          Covers a private chat. Nocheh skips it; edit to remove it.
                        </p>
                      )}
                    </TableCell>
                    <TableCell className="text-sm whitespace-nowrap stacked:order-1">
                      <span className="inline-flex items-center gap-1.5">
                        <Dot tone={state.tone} />
                        {state.label}
                      </span>
                    </TableCell>
                    <TableCell className="text-sm whitespace-nowrap text-muted-foreground">{covers}</TableCell>
                    <TableCell className="py-1.5 text-right stacked:order-1 stacked:ml-auto">
                      <Button size="sm" variant="ghost" onClick={() => setEditing(item)}>
                        Edit
                      </Button>
                    </TableCell>
                    <TableCell>
                      <Switch
                        aria-label={'Automatic organizing: ' + item.name}
                        checked={item.enabled && !item.expired}
                        disabled={command.busy || !!item.expired}
                        onCheckedChange={value => void toggle(item, value)}
                      />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        ))
      )}
      {command.error && (
        <SectionBody>
          <Notice tone="bad">{command.error}</Notice>
        </SectionBody>
      )}
      {recent.length > 0 && (
        <>
          <h3 className="border-y px-4 py-2 text-xs font-medium text-muted-foreground">
            Recent suggestions and changes
          </h3>
          <Table stack aria-label="Recent suggestions and changes">
            <TableHeader className="sr-only">
              <TableRow>
                <TableHead scope="col">Change</TableHead>
                <TableHead scope="col">When</TableHead>
                <TableHead scope="col">Status</TableHead>
                <TableHead scope="col">Open</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {recent.map(item => (
                <TableRow key={item.id} className="text-sm">
                  <TableCell className="stacked:w-full">{item.proposal?.reason || 'Organizing change'}</TableCell>
                  <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                    {when(item.created_at)}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {item.state === 'review' ? (
                      <span className="text-muted-foreground">Waiting for you</span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5">
                        <Dot tone={item.state === 'applied' ? 'good' : item.state === 'failed' ? 'bad' : 'neutral'} />
                        {proposalState(item.state)}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-right stacked:ml-auto">
                    <a className="link font-medium" href={decisionLink('knowledge', item.id)}>
                      {item.state === 'review' ? 'Review' : 'Open'}
                    </a>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </>
      )}
      {proposals.error && <p className="px-4 py-3 text-xs text-muted-foreground">Couldn’t load recent suggestions.</p>}
      {editing && <DelegationDialog item={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Section>
  );
}

function DelegationDialog({item, onClose}: {item: Delegation | null; onClose: () => void}) {
  const feedback = useFeedback();
  const command = useCommand();
  const chats = useChats();
  const [name, setName] = useState(item?.name ?? 'Organize my chats');
  // One saved earlier may still name a private chat; editing it leaves that chat out (ADR-0242). What a chat is comes
  // from the chat directory, so a chat it doesn't know counts as private too. A chat it hasn't answered for yet is
  // kept, and saving waits until it has.
  const [chosen, setScopes] = useState<string[]>(item?.scopes ?? []);
  const scopes = chosen.filter(scope => !chats.notGroup(scope));
  const waiting = scopes.some(scope => !chats.settled(scope));
  // A new permission starts off; turning it on is what lets Nocheh create projects (ADR-0247).
  const [enabled, setEnabled] = useState(item?.enabled ?? false);
  const [until, setUntil] = useState(item?.expires_at && !item.expired ? item.expires_at.slice(0, 10) : '');
  const [resume, setResume] = useState(false);
  const suspended = (item?.suspended_scopes ?? []).filter(scope => scopes.includes(scope));
  const save = async () => {
    const result = await command.run('/organization/delegations', {
      ...(item ? {id: item.id} : {}),
      name: name.trim(),
      scopes,
      // Kept as saved: a delegation only creates projects, so it never moves a chat into one (ADR-0247).
      project_ids: item?.project_ids ?? [],
      enabled,
      resume_scopes: resume ? suspended : [],
      expires_at: until ? new Date(until + 'T23:59:59').toISOString() : null,
      expected_revision: item?.revision ?? 0,
    });
    if (result) {
      feedback.toast('Saved.');
      onClose();
    }
  };
  return (
    <Dialog
      open
      onOpenChange={open => !open && onClose()}
      title={item ? 'Automatic organizing' : 'Allow automatic organizing'}
      description="While it is on, Nocheh may create projects from what it learns in these chats, and nothing more. Moving a chat into or out of a project always asks you, as everything else does."
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={command.busy}>
            Cancel
          </Button>
          <Action busy={command.busy} disabled={waiting || !name.trim() || !scopes.length} onClick={() => void save()}>
            Save
          </Action>
        </>
      }
    >
      <div className="space-y-5">
        <FormField label="Name" htmlFor="delegation-name">
          <Input id="delegation-name" value={name} maxLength={200} onChange={event => setName(event.target.value)} />
        </FormField>
        <ChatPicker
          label="Chats it may organize"
          multiple
          value={scopes}
          onChange={setScopes}
          groupsOnly
          hint="Groups and topics only. Choosing a group doesn’t include its topics."
        />
        <div className="space-y-3">
          <label className="flex items-center justify-between gap-4 text-sm">
            <span>On</span>
            <Switch aria-label="On" checked={enabled} onCheckedChange={setEnabled} />
          </label>
          <FormField
            label="Last day"
            htmlFor="delegation-until"
            hint="Optional. Leave empty to keep it until you turn it off."
          >
            <Input
              id="delegation-until"
              type="date"
              className="w-48"
              min={new Date(Date.now() + 864e5).toISOString().slice(0, 10)}
              value={until}
              onChange={event => setUntil(event.target.value)}
            />
          </FormField>
        </div>
        {suspended.length > 0 && (
          <Notice tone="warn" title={`Paused in ${suspended.length === 1 ? 'one chat' : suspended.length + ' chats'}`}>
            You changed these chats’ projects yourself, so Nocheh stopped organizing them.
            <TickLine className="mt-2" checked={resume} onChange={setResume}>
              Let Nocheh continue from where they are now
            </TickLine>
          </Notice>
        )}
        {command.error && <Notice tone="bad">{command.error}</Notice>}
      </div>
    </Dialog>
  );
}
