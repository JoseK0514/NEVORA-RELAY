// Team and devices: people with access, invitations, and the kitchen's screens; and access for support. The server decides who may
// be given what; these screens only offer what it offered.
import { useEffect, useMemo, useState } from 'react';
import { t } from '../../i18n.ts';
import type { CommandReceipt } from '../../api.ts';
import { role as roleName } from '../../format.ts';
import type { ActionRunner } from '../../model.ts';
import { ActionButton, Banner, Icon, type IconName, Sheet } from '../../ui/parts.tsx';
import { SlowNote } from '../../ui/wait.tsx';
import { ConfirmSheet, Field, FormSheet, ReasonField, ReasonSheet, Row, Screen, Section, together, useActions, useLoad, useOwner } from '../kit.tsx';
import { toMore, useBackToSetup } from '../setup.ts';
import type { Part } from '../skeleton.tsx';
import { Checks, Choices, Fact, Fold, LoadNote, Note, type OneTimeCode, OneTimeCodeSheet, useZone } from './parts.tsx';
import { nextScreenName } from './screenName.ts';
import { Stepper } from './setup.tsx';
import type { Device, DeviceList, Invitation, Member, StationRef, Team } from './shapes.ts';
import { dateTime, deviceMode, initials, join, permissionLabel, pinWellFormed, time } from './words.ts';

/** The code the server shows once, when the answer carries one. */
export function onceCode(receipt: CommandReceipt): string | null {
  const once = receipt.result?.shownOnce as { code?: unknown } | undefined;
  return typeof once?.code === 'string' ? once.code : null;
}

/**
 * Sends what creates a code and hands the code over, which puts the code's sheet in this one's place.
 * The server gives a code once. If that answer was lost, `lost` says what to do instead.
 */
async function codeFrom(runner: ActionRunner, done: (code: string) => void, send: () => Promise<CommandReceipt>, lost: () => string): Promise<boolean> {
  let code: string | null = null;
  const ok = await runner.run('code', async () => {
    code = onceCode(await send());
  });
  if (!ok) return false;
  if (code === null) runner.fail(new Error(`${t('The code couldn’t be shown')}. ${lost()}`));
  else done(code);
  return false;
}

/**
 * A code is used on another device, before that device has a session, and an older server
 * does not announce it. While one is waiting, the list is read again by itself, so whoever handed the code
 * over sees it arrive.
 */
function useWatchWhile(waiting: boolean, reload: () => Promise<void>): void {
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void reload();
    }, 5000);
    return () => clearInterval(timer);
  }, [waiting, reload]);
}

/** A screen named after its station says it once. */
const otherThan = (name: string, stations: string): string => (stations === name ? '' : stations);
const listStations = (ids: readonly string[] | null, stations: readonly StationRef[]): string => stations.filter((s) => ids?.includes(s.id)).map((s) => s.label).join(', ');

const seesTeam = ['team.manage', 'team.kitchen'];

type PeopleSheet = { kind: 'invite' } | { kind: 'member'; member: Member } | { kind: 'cancel'; invitation: Invitation } | { kind: 'code'; code: OneTimeCode };

const PEOPLE_SHAPE: Part[] = [
  { title: true, rows: 4, icon: true, detail: 1, end: true },
  { title: true, rows: 3, icon: true, detail: 2, foot: true },
];
const DEVICES_SHAPE: Part[] = [{ title: true, rows: 3, icon: true, detail: 2, foot: true }];

/** Who works here and the screens they work at. Both are read before either is drawn, so nothing arrives under a finger. */
export function TeamScreen() {
  const owner = useOwner();
  const runner = useActions();
  const back = useBackToSetup();
  const people = owner.canAny(seesTeam);
  const screens = owner.can('devices.manage');
  const team = useLoad<Team>(people || !screens ? '/team' : null);
  const devices = useLoad<DeviceList>(screens ? '/devices' : null);
  useWatchWhile((team.data?.invitations.length ?? 0) > 0, team.reload);
  useWatchWhile((devices.data?.pendingEnrollments.length ?? 0) > 0, devices.reload);
  const both = useMemo(() => [team.data, devices.data], [team.data, devices.data]);
  return (
    <Screen
      title={people ? t('Team and devices') : t('Devices')}
      back={back}
      runner={runner}
      load={people || !screens ? together<unknown>(team, screens ? devices : null) : devices}
      also={both}
      waiting={people && screens ? PEOPLE_SHAPE : DEVICES_SHAPE}
      testId="team"
    >
      {() => (
        <>
          {team.data ? <People team={team.data} runner={runner} /> : null}
          {devices.data ? (
            <KitchenScreens list={devices.data} runner={runner} />
          ) : screens ? (
            <Section title={t('Kitchen screens')}>
              <LoadNote load={devices} />
            </Section>
          ) : null}
        </>
      )}
    </Screen>
  );
}

function People({ team, runner }: { team: Team; runner: ActionRunner }) {
  const owner = useOwner();
  const zone = useZone();
  const [sheet, setSheet] = useState<PeopleSheet | null>(null);
  const close = () => setSheet(null);
  return (
    <>
      <Section title={team.canManageAll ? t('People') : t('Kitchen and pass staff')} footer={team.canManageAll ? undefined : t('Only the owner can invite people or change what they can do.')} testId="people">
        {team.members.length === 0 ? <Note>{t('Nobody yet. The owner invites kitchen and pass staff.')}</Note> : null}
        {team.members.map((member) => (
          <MemberRow key={member.membershipId} member={member} team={team} open={() => setSheet({ kind: 'member', member })} />
        ))}
        {/* Someone who looks after the kitchen staff only invites nobody, and is not shown a way to. */}
        {team.canManageAll && owner.can('team.manage') ? <AddRow icon="addPerson" title={t('Invite someone')} onClick={() => setSheet({ kind: 'invite' })} testId="invite-person" /> : null}
      </Section>
      {team.canManageAll && team.invitations.length > 0 ? (
        <Section title={t('Invitations')} footer={t('Give the code to the person yourself. It works once.')} testId="invitations">
          {team.invitations.map((invitation) => (
            <div className="o-row d-wrap" key={invitation.id} data-testid={`invitation-${invitation.displayName}`}>
              <span className="o-words">
                <span className="o-row-title">{invitation.displayName}</span>
                <span className="o-row-detail">
                  {roleName(invitation.role)} · {invitation.email}
                </span>
                <span className="o-row-detail">
                  {t('Code expires %@ · invited by %@', dateTime(invitation.expiresAt, zone), invitation.createdBy)}
                </span>
                {invitation.reason ? <span className="o-row-detail">{t('Reason: %@', invitation.reason)}</span> : null}
              </span>
              <ActionButton title={t('Cancel invitation')} kind="plain" small label={t('Cancel the invitation for %@', invitation.displayName)} onClick={() => setSheet({ kind: 'cancel', invitation })} />
            </div>
          ))}
        </Section>
      ) : null}
      {sheet?.kind === 'invite' ? <InviteSheet team={team} onClose={close} done={(code) => setSheet({ kind: 'code', code })} /> : null}
      {sheet?.kind === 'member' ? (
        <MemberSheet
          member={sheet.member}
          team={team}
          onClose={close}
          done={(message) => runner.confirm(message)}
          onCode={(code) =>
            setSheet({
              kind: 'code',
              code: { title: t('Password code'), explanation: t('Give this code to %@ in person. On the sign-in screen they choose “Forgot password?”, then “I have a code from the owner”, enter it and choose a new password. It works once, for one hour.', sheet.member.displayName), code },
            })
          }
        />
      ) : null}
      {sheet?.kind === 'cancel' ? (
        <ConfirmSheet
          title={t('Cancel this invitation?')}
          message={t('The code for %@ stops working. You can invite them again later.', sheet.invitation.displayName)}
          confirm={t('Cancel invitation')}
          cancel={t('Keep it')}
          act={() => owner.command('access.revokeInvitation', { invitationId: sheet.invitation.id })}
          done={() => runner.confirm(t('Invitation for %@ canceled. The code no longer works.', sheet.invitation.displayName))}
          onClose={close}
        />
      ) : null}
      {sheet?.kind === 'code' ? <OneTimeCodeSheet {...sheet.code} onDone={close} /> : null}
    </>
  );
}

/** The last row of a list: what adds to it. */
const AddRow = ({ icon, title, onClick, testId }: { icon: IconName; title: string; onClick: () => void; testId: string }) => (
  <Row icon={icon} tone="info" title={<span className="d-do">{title}</span>} onClick={onClick} testId={testId} />
);

function MemberRow({ member, team, open }: { member: Member; team: Team; open: () => void }) {
  const zone = useZone();
  const opens = team.canManageAll ? member.role !== 'owner' && !member.isYou : member.canSetPin || member.canRemove;
  const stations = listStations(member.stationIds, team.stations);
  const inside = (
    <>
      <span className="d-initials" aria-hidden="true">
        {initials(member.displayName)}
      </span>
      <span className="o-words">
        <span className="o-row-title">
          {member.displayName}
          {member.isYou ? <span className="d-aside"> {t('You')}</span> : null}
        </span>
        {member.email ? <span className="o-row-detail">{member.email}</span> : null}
        {stations ? <span className="o-row-detail">{t('Stations: %@', stations)}</span> : null}
        {!member.hasPin && member.role !== 'support' ? (
          <span className="tone-warning small">
            <Icon name="alert" size={16} /> {member.isYou ? t('No PIN yet. Set it under Setup, then My account.') : member.canSetPin && opens ? t('No PIN yet. Tap to set one.') : t('No PIN yet: can’t unlock kitchen devices')}
          </span>
        ) : null}
        {member.expiresAt ? (
          <span className={member.expired ? 'tone-critical small' : 'o-row-detail'}>
            <Icon name="clock" size={16} /> {member.expired ? t('Access ended %@', dateTime(member.expiresAt, zone)) : t('Access ends %@', dateTime(member.expiresAt, zone))}
          </span>
        ) : null}
        {member.reason ? <span className="o-row-detail">{t('Reason: %@', member.reason)}</span> : null}
      </span>
      <span className="d-role">{roleName(member.role)}</span>
    </>
  );
  // An owner's access, and one's own, is not changed here.
  if (!opens) return <div className="o-row d-member" data-testid={`member-${member.displayName}`}>{inside}</div>;
  return (
    <button type="button" className="o-row o-row-link d-member" onClick={open} data-testid={`member-${member.displayName}`}>
      {inside}
      <Icon name="chevron" size={16} />
    </button>
  );
}

function PermissionChecks({ allowed, value, onChange }: { allowed: readonly string[]; value: readonly string[]; onChange: (next: string[]) => void }) {
  return <Checks legend={t('Can do')} options={allowed.map((p) => [p, permissionLabel(p)] as const)} value={value} onChange={onChange} testId="permissions" />;
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

/** What the invitation still needs, said one thing at a time beside the button that waits for it. */
function stillNeeded(name: string, email: string, choice: { reason: string } | { permissions: readonly string[] }): string | null {
  if (name.trim() === '') return t('Enter the person’s name.');
  if (!EMAIL.test(email.trim())) return t('Enter a valid email address.');
  if ('permissions' in choice) return choice.permissions.length === 0 ? t('Choose at least one permission.') : null;
  return choice.reason.trim().length < 10 ? t('Write a reason with 10 to 300 characters.') : null;
}

/** A name, an email and a role are enough for nearly everyone. The rest waits behind one row. */
function InviteSheet({ team, support = false, done, onClose }: { team: Team; support?: boolean; done: (code: OneTimeCode) => void; onClose: () => void }) {
  const owner = useOwner();
  const runner = useActions();
  // Access for support is given on its own page.
  const roles = team.roles.filter((r) => r.role !== 'support');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState(() => (roles.some((r) => r.role === 'kitchen') ? 'kitchen' : (roles[0]?.role ?? 'kitchen')));
  const option = roles.find((r) => r.role === role);
  const [permissions, setPermissions] = useState<string[]>(() => option?.defaults ?? []);
  const [stations, setStations] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const [hours, setHours] = useState(24);
  /** It was made, and its code never arrived: another one would only add a second. */
  const [lost, setLost] = useState(false);
  const needed = stillNeeded(name, email, support ? { reason } : { permissions });
  const submit = () =>
    codeFrom(
      runner,
      (code) => done({ title: t('Invitation code'), explanation: t('Give this code to %@. On their own phone they open Relay and tap “I have a code”.', name.trim()), code }),
      () =>
        owner.command('access.invite', {
          displayName: name.trim(),
          email: email.trim(),
          ...(support ? { role: 'support', reason: reason.trim(), accessHours: hours } : { role, permissions: [...permissions].sort(), ...(stations.length > 0 ? { stationIds: [...stations].sort() } : {}) }),
        }),
      () => {
        setLost(true);
        return t('The invitation is in the list without its code. Cancel it there, then invite them again.');
      },
    );
  return (
    <FormSheet title={support ? t('Support access') : t('Invite')} confirm={t('Create code')} disabled={needed !== null || lost} runner={runner} submit={submit} onClose={onClose} testId="invite-sheet">
      <Field label={t('Name')}>{(id) => <input id={id} autoComplete="off" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} data-testid="invite-name" />}</Field>
      <Field label={t('Email')} hint={t('Relay doesn’t email the invitation. You give them the code.')}>
        {(id, describedBy) => <input id={id} type="email" autoComplete="off" autoCapitalize="none" spellCheck={false} aria-describedby={describedBy} value={email} onChange={(e) => setEmail(e.target.value)} data-testid="invite-email" />}
      </Field>
      {support ? (
        <>
          <ReasonField label={t('Why is this access needed?')} hint={t('Support sees diagnostics only. Access ends on its own.')} value={reason} onChange={setReason} />
          <div className="d-target">
            <span className="o-row-title">{t('Ends after')}</span>
            <Stepper value={hours} min={1} max={72} unit={hours === 1 ? t('hour') : t('hours')} label={t('Ends after, in hours')} onChange={setHours} testId="invite-hours" />
          </div>
        </>
      ) : (
        <Choices
          legend={t('Role')}
          options={roles.map((r) => [r.role, roleName(r.role)] as const)}
          value={role}
          onChange={(next) => {
            setRole(next);
            setPermissions(roles.find((r) => r.role === next)?.defaults ?? []);
            setStations([]);
          }}
          testId="invite-role"
        />
      )}
      {!support && option ? (
        <div className="o-ways">
          <Fold title={t('Change what they can do')} testId="invite-choices">
            <PermissionChecks allowed={option.allowed} value={permissions} onChange={setPermissions} />
          </Fold>
          {role === 'kitchen' && team.stations.length > 0 ? (
            <Fold title={t('Only some stations')} testId="invite-stations">
              <StationChecks stations={team.stations} value={stations} onChange={setStations} />
            </Fold>
          ) : null}
        </div>
      ) : null}
      {/* Why there is no code yet. Its line stays, so the buttons do not move while the sheet is filled in. */}
      <p className="o-note o-held" role="status" data-testid="invite-help">
        {needed}
      </p>
    </FormSheet>
  );
}

/** Someone from support, for a while: apart from the people who work here. */
export function SupportScreen() {
  const owner = useOwner();
  const zone = useZone();
  const load = useLoad<Team>('/team');
  const [sheet, setSheet] = useState<'give' | OneTimeCode | null>(null);
  useWatchWhile((load.data?.invitations.length ?? 0) > 0, load.reload);
  return (
    <Screen title={t('Support access')} back={toMore} load={load} waiting={[{ rows: 2, foot: true }]} testId="support">
      {(team) => {
        const people = team.members.filter((m) => m.role === 'support');
        const waiting = team.invitations.filter((i) => i.role === 'support');
        const gives = owner.can('team.manage') && team.roles.some((r) => r.role === 'support');
        return (
          <>
            <Section footer={t('Support sees diagnostics only. Access ends on its own. To end it now, open the person under Team and devices.')}>
              {people.length + waiting.length === 0 ? <Note>{t('Nobody from support has access.')}</Note> : null}
              {people.map((person) => (
                <Row key={person.membershipId} title={person.displayName} detail={person.expiresAt ? (person.expired ? t('Access ended %@', dateTime(person.expiresAt, zone)) : t('Access ends %@', dateTime(person.expiresAt, zone))) : undefined} testId={`support-${person.displayName}`} />
              ))}
              {waiting.map((invitation) => (
                <Row key={invitation.id} title={invitation.displayName} detail={t('Code expires %@', dateTime(invitation.expiresAt, zone))} testId={`support-${invitation.displayName}`} />
              ))}
              {gives ? <AddRow icon="addPerson" title={t('Give support access')} onClick={() => setSheet('give')} testId="give-support" /> : null}
            </Section>
            {sheet === 'give' ? <InviteSheet team={team} support onClose={() => setSheet(null)} done={setSheet} /> : sheet ? <OneTimeCodeSheet {...sheet} onDone={() => setSheet(null)} /> : null}
          </>
        );
      }}
    </Screen>
  );
}

function StationChecks({ stations, value, onChange, legend = t('Stations'), hint = t('Leave all off to allow every station.') }: { stations: readonly StationRef[]; value: readonly string[]; onChange: (next: string[]) => void; legend?: string; hint?: string }) {
  return (
    <div>
      <Checks legend={legend} options={stations.map((s) => [s.id, s.label] as const)} value={value} onChange={onChange} testId="stations" />
      {hint ? <p className="o-note">{hint}</p> : null}
    </div>
  );
}

function MemberSheet({ member, team, done, onCode, onClose }: { member: Member; team: Team; done: (message: string) => void; onCode: (code: string) => void; onClose: () => void }) {
  const owner = useOwner();
  const runner = useActions();
  const [permissions, setPermissions] = useState<string[]>(member.permissions ?? []);
  const [stations, setStations] = useState<string[]>(member.stationIds ?? []);
  const [pin, setPin] = useState('');
  /** Saved by itself, because the rest of this sheet was refused after it. */
  const [pinKept, setPinKept] = useState(false);
  const [removing, setRemoving] = useState(false);
  const option = team.roles.find((r) => r.role === member.role);
  const allowed = [...new Set([...(option?.allowed ?? []), ...(member.permissions ?? [])])];
  const id = member.membershipId;
  const kitchen = member.role === 'kitchen';
  const setNewPin = () => runner.run('pin', () => owner.command('access.setPin', { membershipId: id, pin }));
  const pinSet = () => done(t('New PIN set for %@', member.displayName));
  // A PIN that was typed goes with everything else here. If either is refused, the sheet stays, with what is not saved yet.
  const save = async () => {
    setPinKept(false);
    if (pin && !(await setNewPin())) return false;
    const ok = await runner.run('grant', () => owner.command('access.updateGrant', { membershipId: id, permissions: [...permissions].sort(), ...(kitchen ? { stationIds: [...stations].sort() } : {}) }));
    if (!ok) {
      if (pin) {
        setPin('');
        setPinKept(true);
      }
      return false;
    }
    if (pin) pinSet();
    else done(t('Access updated for %@', member.displayName));
    return true;
  };
  // One sheet at a time: asking for the reason takes this one's place.
  if (removing) {
    const here = owner.state.place?.location.name ?? t('this location');
    let elsewhere = false;
    return (
      <ReasonSheet
        title={t('Remove %@’s access?', member.displayName)}
        message={t('They lose access to %@ immediately, on every device. The reason is kept in the audit log.', here)}
        confirm={t('Remove access')}
        danger
        suggestions={[t('No longer works here'), t('Changed role'), t('Added by mistake')]}
        submit={async (reason) => {
          elsewhere = (await owner.command('access.revokeMember', { membershipId: id, reason })).result?.stillAtAnotherLocation === true;
        }}
        done={() => done(elsewhere ? t('%@ removed from %@. They keep their access at another location.', member.displayName, here) : t('Access removed for %@', member.displayName))}
        onClose={onClose}
        testId="remove-sheet"
      />
    );
  }
  const short = pin !== '' && !pinWellFormed(pin);
  const facts = (
    <div className="d-facts">
      <Fact label={t('Role')} value={roleName(member.role)} />
      {member.email ? <Fact label={t('Email')} value={member.email} /> : null}
    </div>
  );
  const pinPart = member.canSetPin ? (
    <div className="d-block">
      <Field label={t('New PIN (4 to 8 digits)')} hint={<OneOf first={!short} texts={[t('A new PIN signs them out of kitchen devices.'), team.canManageAll ? t('A PIN has 4 to 8 digits. Clear it to keep the old one.') : t('A PIN has 4 to 8 digits.')]} />}>
        {(fieldId, describedBy) => <input id={fieldId} type="password" inputMode="numeric" autoComplete="off" maxLength={8} aria-describedby={describedBy} value={pin} onChange={(e) => setPin(e.target.value)} data-testid="member-pin" />}
      </Field>
    </div>
  ) : member.role !== 'owner' && !member.isYou ? (
    <p className="o-note" data-testid="member-pin-elsewhere">
      {t('%@ also works at a location you don’t manage, and their PIN opens the screens there too. Ask the owner to set a new one.', member.displayName)}
    </p>
  ) : null;
  const removePart = member.canRemove ? (
    <div className="d-block">
      <span className="d-danger">
        <ActionButton title={t('Remove access')} kind="plain" small onClick={() => setRemoving(true)} testId="remove-access" />
      </span>
      <p className="o-note">{t('Takes effect immediately on every device.')}</p>
    </div>
  ) : null;
  // Someone who only looks after the kitchen staff: a PIN and a way out, or the way out alone.
  if (!team.canManageAll && member.canSetPin) {
    const set = async () => {
      const ok = await setNewPin();
      if (ok) pinSet();
      return ok;
    };
    return (
      <FormSheet title={member.displayName} confirm={t('Set PIN')} disabled={!pinWellFormed(pin)} runner={runner} submit={set} onClose={onClose} testId="member-sheet">
        {facts}
        {pinPart}
        {removePart}
      </FormSheet>
    );
  }
  if (!team.canManageAll) {
    return (
      <Sheet title={member.displayName} onClose={onClose} testId="member-sheet">
        <Refusal runner={runner} />
        {facts}
        {pinPart}
        {removePart}
        <div className="sheet-actions">
          <ActionButton title={t('Done')} kind="plain" onClick={onClose} testId="member-done" />
        </div>
      </Sheet>
    );
  }
  return (
    <FormSheet title={member.displayName} confirm={t('Save')} disabled={permissions.length === 0 || short} runner={runner} submit={save} onClose={onClose} testId="member-sheet">
      {pinKept ? (
        <p className="o-good" role="status" data-testid="member-pin-kept">
          <Icon name="done" /> <span>{t('New PIN set for %@', member.displayName)}</span>
        </p>
      ) : null}
      {facts}
      <PermissionChecks allowed={allowed} value={permissions} onChange={setPermissions} />
      {kitchen && team.stations.length > 0 ? <StationChecks stations={team.stations} value={stations} onChange={setStations} /> : null}
      {pinPart}
      {member.canResetPassword ? (
        <div className="d-block">
          <ActionButton title={t('Create a password code')} kind="plain" small pending={runner.isPending('code')} onClick={() => void codeFrom(runner, onCode, () => owner.command('access.createPasswordReset', { membershipId: id }), () => t('Tap Create a password code again to make a new one.'))} testId="password-code" />
          <p className="o-note">{t('It works once, for one hour.')}</p>
        </div>
      ) : null}
      {removePart}
    </FormSheet>
  );
}

/** One of two hints in the same place, which is as large as the larger: nothing moves when it changes. */
function OneOf({ first, texts }: { first: boolean; texts: [string, string] }) {
  return (
    <span className="d-either">
      {texts.map((text, i) => {
        const shown = first === (i === 0);
        return (
          <span key={text} className={i === 1 ? 'tone-warning' : undefined} data-hidden={shown ? undefined : ''} aria-hidden={shown ? undefined : true}>
            {text}
          </span>
        );
      })}
    </span>
  );
}

/** What the server refused, inside the sheet where it was asked. */
function Refusal({ runner }: { runner: ActionRunner }) {
  return runner.feedback?.kind === 'error' ? <Banner tone="critical" text={runner.feedback.message} testId="form-refusal" /> : null;
}

// MARK: Kitchen screens

type ScreenSheet = { kind: 'add' } | { kind: 'remove'; device: Device } | { kind: 'code'; code: OneTimeCode };

function KitchenScreens({ list, runner }: { list: DeviceList; runner: ActionRunner }) {
  const owner = useOwner();
  const zone = useZone();
  const [sheet, setSheet] = useState<ScreenSheet | null>(null);
  const close = () => setSheet(null);
  const active = list.devices.filter((d) => d.status === 'active');
  const removed = list.devices.filter((d) => d.status !== 'active');
  return (
    <>
      <Section title={t('Kitchen screens')} testId="devices">
        {active.map((device) => (
          <div className="o-row d-wrap" key={device.id} data-testid={`device-${device.label}`}>
            <span className="o-icon">
              <Icon name="tablet" />
            </span>
            <span className="o-words">
              <span className="o-row-title">{device.label}</span>
              <span className="o-row-detail">{join([deviceMode(device.mode), otherThan(device.label, listStations(device.stationIds, list.stations))])}</span>
              <span className="o-row-detail">
                <Icon name={device.unlockedBy ? 'person' : 'lock'} size={16} /> {device.unlockedBy ? t('In use by %@', device.unlockedBy) : t('Locked')}
              </span>
              {device.lastSeenAt ? <span className="o-row-detail">{t('Last seen %@', dateTime(device.lastSeenAt, zone))}</span> : null}
              <span className="o-row-detail">
                {t('Paired by %@ on %@', device.enrolledBy, dateTime(device.enrolledAt, zone))}
              </span>
            </span>
            <ActionButton title={t('Remove')} kind="plain" small label={t('Remove %@', device.label)} onClick={() => setSheet({ kind: 'remove', device })} testId={`device-remove-${device.label}`} />
          </div>
        ))}
        <AddRow icon="plus" title={t('Add a kitchen screen')} onClick={() => setSheet({ kind: 'add' })} testId="pair-device" />
      </Section>
      {list.pendingEnrollments.length > 0 ? (
        <Section title={t('Waiting for their code')} testId="devices-waiting">
          {list.pendingEnrollments.map((pending) => (
            <Note key={pending.id} icon="hourglass" title={pending.label}>
              {join([deviceMode(pending.mode), t('code expires %@', time(pending.expiresAt, zone))])}
            </Note>
          ))}
        </Section>
      ) : null}
      {removed.length > 0 ? (
        <Section>
          <Fold title={t('Removed screens')} testId="devices-removed">
            {removed.map((device) => (
              <Note key={device.id} title={device.label}>
                {device.revokedAt ? t('Removed %@', dateTime(device.revokedAt, zone)) : null}
              </Note>
            ))}
          </Fold>
        </Section>
      ) : null}
      {sheet?.kind === 'add' ? (
        <AddScreenSheet
          list={list}
          onClose={close}
          done={(code) => setSheet({ kind: 'code', code: { title: t('Code for the screen'), explanation: t('On that screen, open Relay, tap “I have a code” and enter this one.'), code } })}
        />
      ) : null}
      {sheet?.kind === 'remove' ? (
        <ConfirmSheet
          title={t('Remove %@?', sheet.device.label)}
          message={t('Anyone using %@ is signed out right away, and it stops showing tickets. To use it again, pair it with a new code.', sheet.device.label)}
          confirm={t('Remove %@', sheet.device.label)}
          act={() => owner.command('access.revokeDevice', { deviceId: sheet.device.id })}
          done={() => runner.confirm(t('%@ removed and signed out', sheet.device.label))}
          onClose={close}
        />
      ) : null}
      {sheet?.kind === 'code' ? <OneTimeCodeSheet {...sheet.code} onDone={close} /> : null}
    </>
  );
}

/** One tap on a station makes the code. Relay names the screen after the station. */
function AddScreenSheet({ list, done, onClose }: { list: DeviceList; done: (code: string) => void; onClose: () => void }) {
  const owner = useOwner();
  const runner = useActions();
  const [chosen, setChosen] = useState<string[]>([]);
  /** Which button was pressed: only that one shows that it is working. */
  const [making, setMaking] = useState<string | null>(null);
  /** It was made, and its code never arrived: another tap would add a second screen. */
  const [lost, setLost] = useState(false);
  const busy = runner.isPending('code');
  const off = busy || lost;
  const taken = [...list.devices.filter((d) => d.status === 'active'), ...list.pendingEnrollments].map((d) => d.label);
  const make = (key: string, name: string, mode: string, stationIds?: string[]) => {
    runner.dismiss();
    setMaking(key);
    void codeFrom(runner, done, () => owner.command('access.createEnrollment', { label: nextScreenName(name, taken), mode, ...(stationIds ? { stationIds } : {}) }), () => {
      setLost(true);
      return t('Close this page and add the screen again. The code nobody saw expires by itself.');
    });
  };
  const choice = (key: string, title: string, icon: IconName, go: () => void) => (
    <Row key={key} icon={icon} title={title} disabled={off} trailing={busy && making === key ? <span className="spinner" aria-hidden="true" /> : undefined} onClick={go} testId={key} />
  );
  const several = list.stations.filter((s) => chosen.includes(s.id));
  // Not while the code is being made: it is shown only once.
  const close = () => {
    if (!busy) onClose();
  };
  return (
    <Sheet title={t('Add a kitchen screen')} onClose={close} testId="pair-sheet">
      <Refusal runner={runner} />
      <section className="d-where" aria-labelledby="where-it-stands">
        <h3 id="where-it-stands">{t('Where will the screen stand?')}</h3>
        {list.stations.length === 0 ? <p className="quiet">{t('There are no stations yet. Add one under Setup, then Menu.')}</p> : null}
        <div className="o-ways">
          {list.stations.map((station) => choice(`screen-${station.label}`, station.label, 'flame', () => make(`screen-${station.label}`, station.label, 'station', [station.id])))}
          {choice('screen-pass', t('Pass'), 'handoff', () => make('screen-pass', t('Pass'), 'expediter'))}
        </div>
      </section>
      <div className="d-where">
        <div className="o-ways">
          {list.stations.length > 1 ? (
            <Fold title={t('More than one station')} testId="screen-several">
              <Checks legend={t('Stations')} options={list.stations.map((s) => [s.id, s.label, off] as const)} value={chosen} onChange={setChosen} testId="stations" />
              <ActionButton
                title={t('Create code')}
                small
                pending={busy && making === 'several'}
                disabled={several.length === 0 || off}
                onClick={() => make('several', several.map((s) => s.label).join(' + '), 'station', several.map((s) => s.id))}
                testId="screen-several-create"
              />
            </Fold>
          ) : null}
          {choice('screen-manager', t('A manager’s device'), 'person', () => make('screen-manager', t('Manager'), 'manager'))}
        </div>
        <p className="o-note">{t('A station or pass screen can only do kitchen work, whoever unlocks it.')}</p>
      </div>
      <div className="sheet-actions">
        <ActionButton title={t('Cancel')} kind="plain" disabled={busy} onClick={close} />
      </div>
      <SlowNote on={busy} />
    </Sheet>
  );
}
