/**
 * "Role and skills": who Nocheh is in a chat and the skills it may use there.
 * They live in the chat's own Hermes profile (its SOUL.md and skills folder);
 * `project:<id>` holds the ones every chat in a project adds. `default` holds the
 * ones the owner's private chat starts from and `default:groups` the ones every
 * group and topic starts from; the private chat's never load in a group. Only the
 * owner sets them.
 */
import {useState} from 'react';
import {Plus, Trash2} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {Textarea} from '@/components/ui/textarea';
import {apiPost, type ApiError} from '../../lib/api';
import {useDraftSource} from '../../lib/drafts';
import {refreshResources, useResource} from '../../lib/resource';
import {FormField} from '../../ui/form';
import {Section, SectionHeader, SectionBody} from '../../ui/section';
import {LoadError, LoadingRows} from '../../ui/states';
import {Drawer} from '../../ui/overlay';

export type Skill = {name: string; description: string; body: string};
type Persona = {scope: string; role: string; skills: Skill[]; revision: string};

const NAME = /^[a-z][a-z0-9-]{0,63}$/;
const LIMITS = {role: 20000, skills: 30, description: 1024, body: 20000};

/** Plain-language problems with the edits, keyed by skill position; `role` for the role. */
export function personaProblems(role: string, skills: Skill[]): Record<string, string> {
  const problems: Record<string, string> = {};
  if (role.length > LIMITS.role) problems.role = `Keep the role under ${LIMITS.role.toLocaleString()} characters.`;
  if (skills.length > LIMITS.skills) problems.skills = `Use at most ${LIMITS.skills} skills.`;
  const seen = new Set<string>();
  skills.forEach((skill, index) => {
    const name = skill.name.trim();
    if (!NAME.test(name))
      problems[index] = 'Name it with lower-case English letters, digits and dashes, like weekly-menu.';
    else if (seen.has(name)) problems[index] = 'Two skills have this name. Give each its own.';
    else if (!skill.description.trim()) problems[index] = 'Say when Nocheh should use this skill.';
    else if (skill.description.length > LIMITS.description)
      problems[index] = `Keep “When to use it” under ${LIMITS.description.toLocaleString()} characters.`;
    else if (!skill.body.trim()) problems[index] = 'Write what Nocheh should do.';
    else if (skill.body.length > LIMITS.body)
      problems[index] = `Keep the instructions under ${LIMITS.body.toLocaleString()} characters.`;
    seen.add(name);
  });
  return problems;
}

const same = (a: Skill[], b: Skill[]) => JSON.stringify(a) === JSON.stringify(b);

export function RoleAndSkills({
  scope,
  where,
  description,
  title = 'Role and skills',
  audience,
}: {
  scope: string;
  where: string;
  description: string;
  title?: string;
  /** Whose default a chat starts from: the owner's private chat's, or the one for groups. */
  audience?: 'owner' | 'group';
}) {
  const project = scope.startsWith('project:');
  const fallback = scope === 'default' || scope === 'default:groups';
  const own = (audience ?? (scope === 'default' ? 'owner' : 'group')) === 'owner';
  const persona = useResource<Persona>('/memory/persona?scope=' + encodeURIComponent(scope));
  const data = persona.data && persona.data.scope === scope ? persona.data : null;
  const [role, setRole] = useState<string | null>(null);
  const [skills, setSkills] = useState<Skill[] | null>(null);
  const [revision, setRevision] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  // The skill open in the drawer, by its place in the list.
  const [open, setOpen] = useState<number | null>(null);
  const currentRole = role ?? data?.role ?? '';
  const currentSkills = skills ?? data?.skills ?? [];
  const problems = personaProblems(currentRole, currentSkills);
  const roleChanged = !!data && role !== null && role.trim() !== data.role;
  const skillsChanged = !!data && skills !== null && !same(skills, data.skills);
  const start = () => setRevision(current => current ?? data?.revision ?? null);
  const reset = () => {
    setRole(null);
    setSkills(null);
    setRevision(null);
    setChecked(false);
    setOpen(null);
  };
  const editSkill = (index: number, change: Partial<Skill>) => {
    start();
    setSkills(currentSkills.map((skill, at) => (at === index ? {...skill, ...change} : skill)));
  };

  useDraftSource({
    id: 'persona:' + scope,
    labels: [...(roleChanged ? ['Role (' + where + ')'] : []), ...(skillsChanged ? ['Skills (' + where + ')'] : [])],
    save: async () => {
      setChecked(true);
      if (Object.keys(problems).length) {
        // A failed save opens the skill it is about.
        const bad = currentSkills.findIndex((_, index) => problems[index]);
        if (bad >= 0) setOpen(current => (current !== null && problems[current] ? current : bad));
        throw new Error('Fix the marked role and skills fields, then save again.');
      }
      try {
        await apiPost('/memory/persona', {
          scope,
          role: currentRole.trim(),
          skills: currentSkills.map(skill => ({
            name: skill.name.trim(),
            description: skill.description.trim(),
            body: skill.body.trim(),
          })),
          revision: revision ?? data?.revision,
        });
        reset();
        await refreshResources();
      } catch (e) {
        throw new Error(
          /conflict|changed/.test((e as ApiError)?.message ?? '')
            ? 'The role or skills were changed somewhere else. Your edits are kept; check them and save again.'
            : 'Couldn’t save the role and skills.',
        );
      }
    },
    discard: reset,
  });

  return (
    <Section>
      <SectionHeader title={title} description={description} />
      <SectionBody>
        {persona.error && !data ? (
          <LoadError what="the role and skills" error={persona.error} />
        ) : !data ? (
          <LoadingRows rows={2} />
        ) : (
          <div className="space-y-5">
            <FormField
              label="Role"
              htmlFor={'role-' + scope}
              error={checked ? problems.role : undefined}
              hint="Who Nocheh is here and how it behaves: its tone, language and what it helps with."
            >
              <Textarea
                id={'role-' + scope}
                dir="auto"
                rows={4}
                value={currentRole}
                placeholder={
                  fallback
                    ? 'No role set. Nocheh uses its built-in one.'
                    : project
                      ? 'Uses the default role for groups.'
                      : own
                        ? 'Uses the default role for your private chat.'
                        : 'Uses its project’s role, or the default role for groups.'
                }
                onChange={event => {
                  start();
                  setRole(event.target.value);
                }}
              />
            </FormField>
            <div className="space-y-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-sm font-medium">Skills</h3>
                <p className="text-xs text-muted-foreground">
                  {fallback
                    ? own
                      ? 'Your private chat can use these.'
                      : 'Every group and topic can use these.'
                    : project
                      ? 'Every chat in this project can use these too, with the default skills for groups. A skill with the same name replaces that one here.'
                      : own
                        ? 'Added to the default skills for your private chat. A skill with the same name replaces that one here.'
                        : 'Added to the default skills for groups and its project’s. A skill with the same name replaces that one here.'}
                </p>
              </div>
              {checked && problems.skills && (
                <p className="text-xs text-destructive" role="alert">
                  {problems.skills}
                </p>
              )}
              {!currentSkills.length ? (
                <p className="text-sm text-muted-foreground">No skills yet.</p>
              ) : (
                <div className="overflow-hidden rounded-lg border">
                  <Table aria-label={'Skills in ' + where} className="table-fixed">
                    <TableHeader>
                      <TableRow>
                        <TableHead scope="col" className="w-2/5 sm:w-1/4">
                          Name
                        </TableHead>
                        <TableHead scope="col">When to use it</TableHead>
                        <TableHead scope="col" className="w-28">
                          <span className="sr-only">Edit or remove</span>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {currentSkills.map((skill, index) => (
                        <TableRow key={index}>
                          <TableCell className="font-mono text-sm break-words">
                            {skill.name || <span className="font-sans text-muted-foreground">New skill</span>}
                          </TableCell>
                          <TableCell className="text-sm text-muted-foreground">
                            <span className="line-clamp-2" dir="auto">
                              {skill.description}
                            </span>
                            {checked && problems[index] && (
                              <span className="block text-xs text-destructive" role="alert">
                                {problems[index]}
                              </span>
                            )}
                          </TableCell>
                          <TableCell className="py-1.5 text-right whitespace-nowrap">
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={`Edit skill ${skill.name || index + 1}`}
                              onClick={() => setOpen(index)}
                            >
                              Edit
                            </Button>
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              aria-label={`Remove skill ${skill.name || index + 1}`}
                              title="Remove this skill"
                              onClick={() => {
                                start();
                                setOpen(null);
                                setSkills(currentSkills.filter((_, at) => at !== index));
                              }}
                            >
                              <Trash2 aria-hidden />
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
              <Button
                variant="outline"
                size="sm"
                disabled={currentSkills.length >= LIMITS.skills}
                onClick={() => {
                  start();
                  setSkills([...currentSkills, {name: '', description: '', body: ''}]);
                  setOpen(currentSkills.length);
                }}
              >
                <Plus aria-hidden /> Add skill
              </Button>
            </div>
          </div>
        )}
      </SectionBody>
      <Drawer
        open={open !== null && !!currentSkills[open]}
        onOpenChange={next => !next && setOpen(null)}
        title={(open !== null && currentSkills[open]?.name) || 'New skill'}
        description={'A skill Nocheh may use in ' + where + '.'}
        footer={
          <>
            <Button onClick={() => setOpen(null)}>Done</Button>
            <p className="ml-auto self-center text-xs text-muted-foreground">Save from the top of the page.</p>
          </>
        }
      >
        {open !== null && currentSkills[open] && (
          <div className="space-y-4">
            <FormField label="Name" htmlFor={`skill-${scope}-${open}-name`}>
              <Input
                id={`skill-${scope}-${open}-name`}
                value={currentSkills[open].name}
                placeholder="weekly-menu"
                autoCapitalize="none"
                spellCheck={false}
                onChange={event => editSkill(open, {name: event.target.value})}
              />
            </FormField>
            <FormField label="When to use it" htmlFor={`skill-${scope}-${open}-when`}>
              <Input
                id={`skill-${scope}-${open}-when`}
                dir="auto"
                value={currentSkills[open].description}
                placeholder="When someone asks what to cook this week."
                onChange={event => editSkill(open, {description: event.target.value})}
              />
            </FormField>
            <FormField
              label="Instructions"
              htmlFor={`skill-${scope}-${open}-body`}
              error={checked ? problems[open] : undefined}
            >
              <Textarea
                id={`skill-${scope}-${open}-body`}
                dir="auto"
                rows={14}
                value={currentSkills[open].body}
                placeholder="What Nocheh should do when this skill applies."
                onChange={event => editSkill(open, {body: event.target.value})}
              />
            </FormField>
          </div>
        )}
      </Drawer>
    </Section>
  );
}
