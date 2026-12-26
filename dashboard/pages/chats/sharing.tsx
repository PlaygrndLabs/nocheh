/** Sharing: which chats' facts may be used in which chat, and how Nocheh asks when a fact from another chat could help. */
import {useState} from 'react';
import {Plus, Share2} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Switch} from '@/components/ui/switch';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {refreshResources, useResource} from '../../lib/resource';
import {setParams} from '../../lib/routes';
import {useParam} from '../../lib/navigation';
import {chatName, unknownChat} from '../../lib/chats-model';
import {useChatDirectory} from '../../lib/chat-directory';
import {Details} from '../../ui/details';
import {Pager} from '../../ui/pager';
import {Section, SectionHeader} from '../../ui/section';
import {EmptyState, LoadError, LoadingRows} from '../../ui/states';
import {modeText, ruleBody, RuleDialog, type Rule} from './rule-dialog';
import {RuleDrawer} from './rule-drawer';
import {ActionError, chatHref, useAction} from './shared';
import {DefaultSuggestions} from './suggestions';
import {RowName} from '../../ui/list';

/** Rules on one page of the table. */
const PAGE = 10;

type RulePage = {rules: Rule[]; next: string | null};

/** The rule `?rule=` names, in a drawer over whatever page asked for it. */
export function OpenRule({rules}: {rules?: Rule[]}) {
  const open = useParam('rule');
  // A chat's page has no list of its own.
  const loaded = useResource<RulePage>(open && !rules ? '/sharing/rules?after=' : null);
  const list = rules ?? loaded.data?.rules;
  const [editing, setEditing] = useState<Rule | null>(null);
  const rule = open ? (list?.find(item => item.id === open) ?? null) : null;
  return (
    <>
      <RuleDrawer
        rule={rule}
        missing={!!list && !rule}
        open={!!open}
        onOpenChange={next => !next && setParams({rule: null})}
        onEdit={setEditing}
      />
      {editing && (
        <RuleDialog
          key={editing.id + ':' + editing.revision}
          rule={editing}
          open
          onOpenChange={next => !next && setEditing(null)}
        />
      )}
    </>
  );
}

export function SharingView() {
  const [pages, setPages] = useState<string[]>(['']);
  const rules = useResource<RulePage>('/sharing/rules?after=' + pages.at(-1));
  const chats = useChatDirectory();
  const [creating, setCreating] = useState(false);
  const action = useAction();
  const defaults = useParam('tab') === 'defaults';
  // A topic is named with its group: "Aurora planning › Bugs".
  const name = (space: string) => {
    const chat = chats.find(space) ?? unknownChat(space);
    const group = chats.find(chats.parentOf(space));
    return (
      <a key={space} href={chatHref(space)} className="underline-offset-4 hover:text-foreground hover:underline">
        {(group ? chatName(group) + ' › ' : '') + chatName(chat)}
      </a>
    );
  };
  const list = rules.data?.rules ?? [];
  // A page of the table is the first ten the server gave; the next one starts after the tenth.
  const shown = list.slice(0, PAGE);
  const next = list.length > PAGE ? shown.at(-1)!.id : (rules.data?.next ?? null);

  return (
    <>
      <Section>
        <SectionHeader
          title="Sharing rules"
          description="A group answer uses only that group, or its whole project while the project shares its group chats. A rule is your exception: it lets a group use facts from others, and you and every member there see what it lets in. Only you make rules."
          action={
            <Button onClick={() => setCreating(true)}>
              <Plus aria-hidden /> New rule
            </Button>
          }
        />
        <div className="border-t">
          {rules.error && !rules.data ? (
            <LoadError className="m-4" what="sharing rules" onRetry={() => void refreshResources()} />
          ) : !rules.data ? (
            <LoadingRows rows={3} />
          ) : shown.length ? (
            <Table stack aria-label="Sharing rules">
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Rule</TableHead>
                  <TableHead scope="col">Shares from</TableHead>
                  <TableHead scope="col">Into</TableHead>
                  <TableHead scope="col">How</TableHead>
                  <TableHead scope="col">On</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map(rule => (
                  <TableRow key={rule.id}>
                    <TableCell className="max-w-0 sm:w-[32%] stacked:w-full stacked:max-w-none">
                      <RowName className="block truncate" onClick={() => setParams({rule: rule.id})}>
                        {rule.name}
                      </RowName>
                      {!!rule.private_sources?.length && (
                        <span className="block truncate text-xs text-warning">
                          Reads a private chat. Nocheh skips it.
                        </span>
                      )}
                    </TableCell>
                    <TableCell
                      className="max-w-0 truncate text-sm text-muted-foreground sm:w-[24%] stacked:max-w-none"
                      dir="auto"
                    >
                      <span className="sm:hidden">From </span>
                      {rule.sources.map((source, index) => [index > 0 && ', ', name(source)])}
                    </TableCell>
                    <TableCell
                      className="max-w-0 truncate text-sm text-muted-foreground sm:w-[20%] stacked:max-w-none"
                      dir="auto"
                    >
                      <span className="sm:hidden">into </span>
                      {name(rule.destination)}
                    </TableCell>
                    <TableCell className="text-sm whitespace-nowrap text-muted-foreground">
                      {modeText[rule.mode].label}
                    </TableCell>
                    <TableCell className="stacked:ml-auto">
                      <Switch
                        checked={rule.enabled}
                        disabled={!!action.busy}
                        aria-label={(rule.enabled ? 'Turn off ' : 'Turn on ') + rule.name}
                        onCheckedChange={enabled =>
                          void action.run(rule.id, '/sharing/rules', ruleBody({...rule, enabled}, rule.revision), {
                            success: enabled ? 'Rule turned on.' : 'Rule turned off.',
                          })
                        }
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <EmptyState icon={Share2} title="No sharing rules">
              The groups of a project share already, while the project’s groups share memory. A rule is for sharing
              between other groups; without one, nothing is used in another chat unless you approve it in the Inbox.
            </EmptyState>
          )}
          {action.error && (
            <div className="px-4 pb-3">
              <ActionError text={action.error} />
            </div>
          )}
        </div>
        <Pager
          page={pages.length - 1}
          hasNext={!!next}
          onPage={page =>
            setPages(current => (page < current.length - 1 ? current.slice(0, page + 1) : [...current, next!]))
          }
        />
      </Section>
      <Section className="px-4 py-3">
        <Details summary="When a fact from another chat could help" open={defaults}>
          <p className="text-sm text-muted-foreground">
            Nocheh can ask you before it shares one. This holds for every chat; one chat’s own answer is on its page.
          </p>
          <DefaultSuggestions />
        </Details>
      </Section>
      {creating && <RuleDialog rule={null} open onOpenChange={next => !next && setCreating(false)} />}
      <OpenRule rules={rules.data?.rules} />
    </>
  );
}
