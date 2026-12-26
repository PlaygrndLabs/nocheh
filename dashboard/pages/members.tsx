/**
 * Members: the people who may talk to Nocheh in your groups and in their own private chat with it, and what each may do
 * there (steps 3 and 4). A line only the owner sees reminds them to check local laws before reading members' chats. The
 * members are a table; a member opens in its place, as one page with its way back. Every switch here saves at once; only
 * the two limits every member shares are typed, and wait for the page's Save. What a change answers shows at once, until
 * the list reloads with it.
 */
import {useState} from 'react';
import {Contact, Scale, UserPlus} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {useParam} from '../lib/navigation';
import {refreshResources} from '../lib/resource';
import {href, setParams} from '../lib/routes';
import {LinkButton} from '../ui/action';
import {Section} from '../ui/section';
import {EmptyState, LoadError} from '../ui/states';
import {Page} from '../ui/page';
import {AddMember} from './members/add';
import {MemberDetail} from './members/detail';
import {useKnownPeople, useLocalLaws, useMembers} from './members/hooks';
import {MemberLimits, MemberList} from './members/list';
import {withAnswers, type MemberAnswer} from './members/model';

export default function MembersPage() {
  const list = useMembers();
  const known = useKnownPeople();
  const laws = useLocalLaws();
  const selected = useParam('member');
  const adding = useParam('add');
  const [answers, setAnswers] = useState<MemberAnswer[]>([]);
  const data = withAnswers(list.data, answers);
  const answered = (answer: MemberAnswer) =>
    setAnswers(current => [...current.filter(item => item.revision > (list.data?.revision ?? -1)), answer]);
  const member = selected ? (data?.members.find(item => item.id === selected) ?? null) : null;
  return (
    <Page
      title="Members"
      description={!selected && 'People who may talk to Nocheh in your groups and in their own private chat with it.'}
      actions={
        !selected && (
          <Button disabled={!data} onClick={() => setParams({add: 'new'})}>
            <UserPlus aria-hidden /> Add member
          </Button>
        )
      }
    >
      {laws && !selected && (
        <p className="flex items-start gap-2 text-sm text-muted-foreground" data-testid="members-local-laws">
          <Scale className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>{laws}</span>
        </p>
      )}
      {list.error && !data && <LoadError what="members" onRetry={() => void refreshResources()} />}
      {selected &&
        (member ? (
          <MemberDetail
            key={member.id}
            member={member}
            members={data?.members ?? []}
            known={known}
            onSaved={answered}
          />
        ) : (
          data && (
            <Section>
              <EmptyState icon={Contact} title="This member isn’t here any more">
                They were removed. Choose another member, or add them again.
                <span className="mt-3 block">
                  <LinkButton href={href('members')}>All members</LinkButton>
                </span>
              </EmptyState>
            </Section>
          )
        ))}
      {!selected && <MemberList list={data} loading={!data && !list.error} known={known} onSaved={answered} />}
      {/* Stays on the page behind an open member, so a limit typed and not saved is kept. */}
      {data && (
        <div hidden={!!selected}>
          <MemberLimits list={data} onSaved={answered} />
        </div>
      )}
      {adding && data && (
        <AddMember
          list={data}
          known={known}
          person={adding === 'new' ? null : adding}
          onClose={() => setParams({add: null})}
          onSaved={answered}
        />
      )}
    </Page>
  );
}
