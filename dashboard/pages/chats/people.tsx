/**
 * "Members here" in one group: you always, then each member Telegram shows in this group, or whose switch here is on
 * while Telegram never said they left. The switch is the one their own page has for this group, so either place changes
 * it (ADR-0523); where it would do nothing, as for a paused member, the row says why and links there instead. Someone
 * seen here who isn't a member has "Make member", which opens the add flow with them.
 */
import {useState} from 'react';
import {UserPlus} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Switch} from '@/components/ui/switch';
import {refreshResources} from '../../lib/resource';
import {href} from '../../lib/routes';
import {chatName, isOn, type Chat} from '../../lib/chats-model';
import {Section, SectionBody, SectionHeader} from '../../ui/section';
import {LoadError, LoadingRows} from '../../ui/states';
import {StatusBadge} from '../../ui/status';
import {addMemberHref, memberHref, useKnownPeople, useMembers} from '../members/hooks';
import {byName, inGroup, memberError, memberHere, personMeta, personName} from '../members/model';
import {ActionError, useAction, type Telegram} from './shared';
import {List} from '../../ui/list';

export function MembersHere({group: chat, telegram}: {group: Chat; telegram: Telegram}) {
  const list = useMembers();
  const known = useKnownPeople();
  const action = useAction(memberError);
  const group = chat.space_id;
  const on = isOn(chat);
  const owner = telegram.ownerAccount;
  // Those switched here during this visit stay listed, also one whose switch was all that listed them.
  const [switched, setSwitched] = useState<string[]>([]);
  const here = inGroup(list.data, group, switched);
  const members = here.members.sort(byName(known));
  const people = here.people.sort(byName(known));
  const talking = members.filter(member => memberHere(member, group)?.label === 'Can talk here').length;

  return (
    <Section>
      <SectionHeader
        title="Members here"
        description={
          on
            ? talking
              ? `You and ${talking} ${talking === 1 ? 'member' : 'members'} can talk to Nocheh here.`
              : 'Only you can talk to Nocheh here, so far.'
            : 'Nocheh is off in this group, so nobody talks to it here until you turn it on.'
        }
        action={
          <a href={href('members')} className="link text-sm font-medium">
            Members page
          </a>
        }
      />
      <SectionBody className="pt-3">
        {list.error && !list.data ? (
          <LoadError what="members" onRetry={() => void refreshResources()} />
        ) : !list.data ? (
          <LoadingRows rows={2} />
        ) : (
          <>
            <List bordered aria-label="Members here">
              <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium" dir="auto">
                    {(owner && known.get(owner)?.name) || 'You'}
                  </p>
                  {owner && <p className="text-xs text-muted-foreground">ID {owner}</p>}
                </div>
                <StatusBadge tone="good">You · always</StatusBadge>
              </li>
              {members.map(member => {
                const status = memberHere(member, group)!;
                const meta = personMeta(member, known);
                const name = personName(member, known);
                // With talk on for them everywhere, this group's own switch decides.
                const decides =
                  status.group.telegram !== 'left' && member.state === 'active' && member.permissions.talk;
                return (
                  <li key={member.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <a
                        href={memberHref(member.id)}
                        className="block truncate text-sm font-medium underline-offset-4 hover:underline"
                        dir="auto"
                      >
                        {name}
                      </a>
                      {meta && <p className="text-xs text-muted-foreground">{meta}</p>}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {status.group.new && <StatusBadge tone="info">New here</StatusBadge>}
                      {decides ? (
                        <Switch
                          checked={status.group.on}
                          disabled={!!action.busy || !on}
                          aria-label={`${name} in ${chatName(chat)}`}
                          onCheckedChange={talk => {
                            setSwitched(ids => [...ids, member.id]);
                            void action.run(
                              member.id,
                              '/members/' + member.id,
                              {changes: {groups: {[group]: talk}}},
                              {success: talk ? `${name} can talk here.` : `${name} is off here.`},
                            );
                          }}
                        />
                      ) : (
                        <a href={memberHref(member.id)} className="rounded-full hover:opacity-80">
                          <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
                        </a>
                      )}
                    </div>
                  </li>
                );
              })}
            </List>
            <ActionError text={action.error} />
            {!members.length && <p className="mt-3 text-sm text-muted-foreground">No members here yet.</p>}
            {people.length > 0 && (
              <>
                <h3 className="mt-5 text-sm font-medium">Seen here, not members</h3>
                <List bordered aria-label="Seen here, not members" className="mt-2">
                  {people.map(person => {
                    const name = personName(person, known);
                    const meta = personMeta(person, known);
                    return (
                      <li key={person.account_id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium" dir="auto">
                            {name}
                          </p>
                          {meta && <p className="text-xs text-muted-foreground">{meta}</p>}
                        </div>
                        <Button variant="outline" asChild size="sm">
                          <a href={addMemberHref(person.account_id)} aria-label={'Make ' + name + ' a member'}>
                            <UserPlus aria-hidden /> Make member
                          </a>
                        </Button>
                      </li>
                    );
                  })}
                </List>
              </>
            )}
            {!people.length && !members.length && (
              <p className="mt-1 text-sm text-muted-foreground">
                People show here once Nocheh sees them write in this group. You can also add a member by their Telegram
                user ID on the Members page.
              </p>
            )}
          </>
        )}
      </SectionBody>
    </Section>
  );
}
