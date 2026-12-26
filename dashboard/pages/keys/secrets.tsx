/**
 * Keys › Saved secrets (ADR-0526): each secret Nocheh keeps, by its placeholder and the name a #credential message gave
 * it, never its value; the chats it was saved from; and the sites and tools it may be used on. An empty list lets it into
 * any action the owner approves; a list lets it only into actions there. Edits join the page's one Save bar.
 */
import {useState} from 'react';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Checkbox} from '@/components/ui/checkbox';
import {Input} from '@/components/ui/input';
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {LockKeyhole} from 'lucide-react';
import {
  SECRET_PLACES_MOST,
  SECRET_TOOLS,
  type SavedSecret,
  type SecretPage,
  type SecretTool,
} from '../../../src/secret-wire';
import {apiPost, type ApiError} from '../../lib/api';
import {useWholeDirectory} from '../../lib/chat-directory';
import {chatName} from '../../lib/chats-model';
import {useDraftSource} from '../../lib/drafts';
import type {Machines} from '../../lib/machines';
import {useParam} from '../../lib/navigation';
import {refreshResources, useResource} from '../../lib/resource';
import {setParams} from '../../lib/routes';
import {dateTime} from '../../lib/system-format';
import {Chip, ChipList} from '../../ui/chip';
import {FormField} from '../../ui/form';
import {Drawer} from '../../ui/overlay';
import {Pager} from '../../ui/pager';
import {Section, SectionHeader} from '../../ui/section';
import {EmptyState, LoadError, LoadingRows, Notice} from '../../ui/states';
import {SearchField} from '../../ui/toolbar';
import {chatHref} from '../chats/shared';
import {useCursorPages, useDebounced, useTableRows} from '../memory/shared';

const toolNames: Record<SecretTool, string> = {
  commands: 'Commands',
  notion: 'Notion',
  github: 'GitHub',
  gmail: 'Gmail',
  sheets: 'Google Sheets',
};
const kindNames: Record<SavedSecret['kind'], string> = {pass: 'Password', key: 'Key', phrase: 'Phrase'};
type From = '' | 'credential' | 'check';

/** An address inside this tab, so closing a secret or changing a filter stays on it. */
const setHere = (patch: Record<string, string | null>, replace = false) =>
  setParams({view: 'secrets', ...patch}, replace);

/** A site as the owner typed it, in the form the server keeps it: lower case, its host only. Null when it is no site. */
export function siteOf(value: string): string | null {
  let entry = value.trim().toLowerCase();
  if (/^https?:\/\//.test(entry)) {
    try {
      entry = new URL(entry).hostname;
    } catch {
      return null;
    }
  }
  entry = entry.replace(/^\*\./, '').replace(/\.$/, '');
  return /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(entry) ? entry : null;
}

/** What one entry of a list reads as: a tool's or machine's name, or the site itself. */
function placeName(entry: string, machines: Map<string, string>): string {
  if (entry in toolNames) return toolNames[entry as SecretTool];
  if (entry.startsWith('machine:')) return 'Machine ' + (machines.get(entry.slice(8)) ?? entry.slice(8, 16));
  return entry;
}

/** "Anywhere you approve", or the list in a few words. */
function placesLine(allowed: string[], machines: Map<string, string>): string {
  if (!allowed.length) return 'Anywhere you approve';
  const names = allowed.map(entry => placeName(entry, machines));
  return names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
}

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((entry, index) => entry === b[index]);

export function SavedSecrets() {
  const open = useParam('secret');
  const from = (useParam('from') ?? '') as From;
  const [query, setQuery] = useState('');
  const needle = useDebounced(query.trim());
  const filter = from + '|' + needle;
  const paging = useCursorPages(filter);
  const params = new URLSearchParams({after: paging.after});
  if (from) params.set('from', from);
  if (needle) params.set('q', needle);
  const list = useResource<SecretPage>('/secrets?' + params, 30000);
  const machines = useResource<Machines>('/machines', 60000);
  const machineNames = new Map((machines.data?.machines ?? []).map(row => [row.id, row.name]));
  const secrets = list.data?.secrets ?? [];
  const {shown, pager} = useTableRows(secrets, paging, list.data?.next, filter);

  // Unsaved lists by placeholder, kept here so closing a secret keeps its edit for the Save bar.
  const [edits, setEdits] = useState<Record<string, string[]>>({});
  const saved = (name: string) => secrets.find(item => item.placeholder === name)?.allowed;
  const changed = Object.entries(edits).filter(([name, allowed]) => {
    const before = saved(name);
    return before && !sameList(before, allowed);
  });
  const edit = (name: string, allowed: string[]) =>
    setEdits(current => ({...current, [name]: [...new Set(allowed)].sort()}));
  useDraftSource({
    id: 'saved-secrets',
    labels: changed.map(([name]) => 'Where ' + name + ' may be used'),
    save: async () => {
      for (const [name, allowed] of changed) {
        try {
          await apiPost('/secrets/' + name.slice(1, -1), {allowed});
        } catch (e) {
          throw new Error(
            /invalid_secret_place/.test((e as ApiError)?.message ?? '')
              ? `${name}: one of its sites is not a site’s address.`
              : `Couldn’t save where ${name} may be used.`,
          );
        }
        setEdits(({[name]: _, ...rest}) => rest);
      }
      await refreshResources();
    },
    discard: () => setEdits({}),
  });

  const row = secrets.find(item => item.placeholder === open) ?? null;
  return (
    <>
      <div className="grid items-end gap-3 sm:grid-cols-2 md:w-120">
        <FormField label="Search" htmlFor="secrets-search">
          <SearchField
            id="secrets-search"
            placeholder="A name or placeholder"
            value={query}
            onChange={event => setQuery(event.target.value)}
          />
        </FormField>
        <FormField label="Show" htmlFor="secrets-from">
          <NativeSelect
            id="secrets-from"
            value={from}
            onChange={event => setHere({from: event.target.value || null, secret: null}, true)}
          >
            <NativeSelectOption value="">All secrets</NativeSelectOption>
            <NativeSelectOption value="credential">Sent with #credential</NativeSelectOption>
            <NativeSelectOption value="check">Found in messages</NativeSelectOption>
          </NativeSelect>
        </FormField>
      </div>
      <Section>
        <SectionHeader
          title="Saved secrets"
          description="The AI sees only each secret’s placeholder. Nocheh puts the real value in only in actions you approve, and only on the sites and tools you list here."
        />
        {list.error && <LoadError className="m-4" what="saved secrets" onRetry={() => void refreshResources()} />}
        {!list.data && !list.error ? (
          <LoadingRows rows={4} />
        ) : list.data && !shown.length ? (
          <EmptyState icon={LockKeyhole} title={needle || from ? 'Nothing matches' : 'No saved secrets yet'}>
            {needle || from
              ? 'Try other words or another filter.'
              : 'Send a password or key with #credential in your private chat or a group, and it shows here.'}
          </EmptyState>
        ) : (
          list.data && (
            <Table stack aria-label="Saved secrets">
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Secret</TableHead>
                  <TableHead scope="col">Saved</TableHead>
                  <TableHead scope="col">May be used on</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map(item => {
                  const allowed = edits[item.placeholder] ?? item.allowed;
                  return (
                    <TableRow
                      key={item.placeholder}
                      className="cursor-pointer"
                      onClick={() => setHere({secret: item.placeholder})}
                    >
                      <TableCell className="stacked:w-full">
                        <button
                          type="button"
                          className="block w-full text-left focus-visible:underline focus-visible:outline-none"
                        >
                          <span className="block truncate text-sm font-medium" dir="auto">
                            {item.label ?? kindNames[item.kind]}
                          </span>
                          <code className="text-xs text-muted-foreground">{item.placeholder}</code>
                        </button>
                      </TableCell>
                      <TableCell className="text-sm whitespace-nowrap text-muted-foreground sm:w-52">
                        {dateTime(item.saved_at)}
                      </TableCell>
                      <TableCell className="text-sm sm:w-72">
                        <span className={allowed.length ? '' : 'text-muted-foreground'}>
                          {placesLine(allowed, machineNames)}
                        </span>
                        {!sameList(allowed, item.allowed) && (
                          <Badge variant="secondary" className="ml-2">
                            Not saved
                          </Badge>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )
        )}
        <Pager {...pager} />
      </Section>
      <Drawer
        open={!!open}
        onOpenChange={value => !value && setHere({secret: null})}
        title={row ? (row.label ?? kindNames[row.kind]) : 'Secret'}
        description={row?.placeholder}
      >
        {!row && list.data && <Notice tone="warn">This secret isn’t in the list as it is filtered now.</Notice>}
        {!row && !list.data && <LoadingRows rows={3} />}
        {row && (
          <SecretDetail
            key={row.placeholder}
            secret={row}
            allowed={edits[row.placeholder] ?? row.allowed}
            onChange={allowed => edit(row.placeholder, allowed)}
            machines={machines.data?.machines ?? []}
          />
        )}
      </Drawer>
    </>
  );
}

function SecretDetail({
  secret,
  allowed,
  onChange,
  machines,
}: {
  secret: SavedSecret;
  allowed: string[];
  onChange: (allowed: string[]) => void;
  machines: Machines['machines'];
}) {
  const directory = useWholeDirectory(60000);
  const [site, setSite] = useState('');
  const [wrong, setWrong] = useState('');
  const sites = allowed.filter(entry => !(entry in toolNames) && !entry.startsWith('machine:'));
  const full = allowed.length >= SECRET_PLACES_MOST;
  const toggle = (entry: string, on: boolean) =>
    onChange(on ? [...allowed, entry] : allowed.filter(other => other !== entry));
  const add = () => {
    const entry = siteOf(site);
    if (!entry) return setWrong('Type a site’s address, such as login.example.com.');
    setWrong('');
    setSite('');
    if (!allowed.includes(entry)) onChange([...allowed, entry]);
  };
  const tools: [string, string][] = [
    ...SECRET_TOOLS.map(tool => [tool, toolNames[tool]] as [string, string]),
    ...machines.map(machine => ['machine:' + machine.id, 'Machine ' + machine.name] as [string, string]),
  ];
  // A machine that was removed stays on the list until the owner takes it off.
  for (const entry of allowed)
    if (entry.startsWith('machine:') && !tools.some(([id]) => id === entry))
      tools.push([entry, 'Machine ' + entry.slice(8, 16) + ' (removed)']);

  return (
    <div className="space-y-6">
      <section className="space-y-1 text-sm">
        <p>
          <Badge variant="secondary">{kindNames[secret.kind]}</Badge>
        </p>
        <p className="text-muted-foreground">Saved {dateTime(secret.saved_at)}</p>
        {secret.chats.length ? (
          <p className="text-muted-foreground">
            Sent with #credential in{' '}
            {secret.chats.map((space, index) => {
              const chat = space ? directory.find(space) : null;
              return (
                <span key={space ?? 'gone-' + index}>
                  {index > 0 && ', '}
                  {chat && space ? (
                    <a className="link" href={chatHref(space)}>
                      {chatName(chat)}
                    </a>
                  ) : (
                    'a chat Nocheh no longer knows'
                  )}
                </span>
              );
            })}
            . It goes only into actions from there and from your private chat.
          </p>
        ) : (
          <p className="text-muted-foreground">Found by the secret check in a message or file.</p>
        )}
      </section>

      <section className="space-y-3 rounded-xl border p-4">
        <div>
          <h3 className="text-sm font-semibold">May be used on</h3>
          <p className="text-sm text-muted-foreground">
            {allowed.length
              ? 'Only these. An action anywhere else that names it stops before it runs.'
              : 'Nothing is listed, so it goes into any action you approve. Pick sites or tools to keep it to them.'}
          </p>
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Tools</legend>
          {tools.map(([id, name]) => (
            <label key={id} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={allowed.includes(id)}
                disabled={full && !allowed.includes(id)}
                onCheckedChange={value => toggle(id, value === true)}
              />
              {name}
            </label>
          ))}
        </fieldset>
        <div className="space-y-2">
          <FormField
            label="Sites"
            htmlFor="secret-site"
            hint="A site covers its own addresses below it: example.com covers login.example.com."
            error={wrong}
          >
            <form
              className="flex gap-2"
              onSubmit={event => {
                event.preventDefault();
                add();
              }}
            >
              <Input
                id="secret-site"
                placeholder="login.example.com"
                value={site}
                disabled={full}
                onChange={event => {
                  setSite(event.target.value);
                  setWrong('');
                }}
              />
              <Button type="submit" variant="outline" disabled={full || !site.trim()}>
                Add
              </Button>
            </form>
          </FormField>
          {sites.length > 0 && (
            <ChipList label="Sites it may be used on">
              {sites.map(entry => (
                <Chip key={entry} item remove={'Take off ' + entry} onRemove={() => toggle(entry, false)}>
                  {entry}
                </Chip>
              ))}
            </ChipList>
          )}
          {full && <p className="text-xs text-muted-foreground">A secret lists up to {SECRET_PLACES_MOST}.</p>}
        </div>
        {!sameList(allowed, secret.allowed) && (
          <p className="text-xs text-muted-foreground">Not saved yet. Save at the top of the page.</p>
        )}
      </section>
    </div>
  );
}
