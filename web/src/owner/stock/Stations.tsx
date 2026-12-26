import { useState } from 'react';
import { t } from '../../i18n.ts';
import { ApiError } from '../../api.ts';
import { ActionButton } from '../../ui/parts.tsx';
import { ConfirmSheet, Empty, Field, FormSheet, Row, Screen, Section, useActions, useLoad, useOwner } from '../kit.tsx';
import { useBackToSetup } from '../setup.ts';
import type { Part } from '../skeleton.tsx';
import { Select, Switch, TextField } from './parts.tsx';
import type { MenuCatalog, Station } from './types.ts';
import { missingPresets, movedText } from './words.ts';

const STATIONS_SHAPE: Part[] = [{ title: true, rows: 3, end: true, foot: true }];

type Open = { kind: 'add' } | { kind: 'rename' | 'remove'; station: Station } | { kind: 'move'; station: Station; hides: boolean };

/** Where food is prepared. Each station gets its own ticket screen. */
export function StationsScreen() {
  const owner = useOwner();
  const load = useLoad<MenuCatalog>('/menu');
  const runner = useActions();
  const [open, setOpen] = useState<Open | null>(null);
  const manage = owner.can('config.manage');
  const back = useBackToSetup();
  const close = () => setOpen(null);
  const add = (label: string) => owner.command('config.createStation', { label });
  return (
    <Screen
      title={t('Stations')}
      back={back}
      load={load}
      waiting={STATIONS_SHAPE}
      runner={runner}
      testId="stations"
      actions={manage ? <ActionButton title={t('Add station')} icon="plus" small onClick={() => setOpen({ kind: 'add' })} testId="add-station" /> : undefined}
    >
      {({ stations }) => {
        const presets = missingPresets(stations);
        return (
          <>
            {stations.length === 0 ? (
              <Section>
                <Empty title={t('No stations yet')} icon="grid">
                  {t('Stations are where food is prepared. Each gets its own ticket screen.')}
                </Empty>
              </Section>
            ) : (
              <Section title={t('Your stations')} footer={t('Closing a station, or it broke down? Move its work to another one first.')}>
                {stations.map((station) => (
                  <Row
                    key={station.id}
                    title={station.label}
                    testId={`station-${station.label}`}
                    trailing={
                      manage ? (
                        <span className="s-row-actions">
                          {stations.length > 1 ? <ActionButton title={t('Move work')} label={t('Move the work of %@ to another station', station.label)} kind="plain" small onClick={() => setOpen({ kind: 'move', station, hides: false })} testId={`station-move-${station.label}`} /> : null}
                          <ActionButton title={t('Rename')} label={t('Rename %@', station.label)} kind="plain" small onClick={() => setOpen({ kind: 'rename', station })} testId={`station-rename-${station.label}`} />
                          <ActionButton title={t('Remove')} label={t('Remove %@', station.label)} kind="plain" small onClick={() => setOpen({ kind: 'remove', station })} testId={`station-remove-${station.label}`} />
                        </span>
                      ) : undefined
                    }
                  />
                ))}
              </Section>
            )}
            {manage && presets.length > 0 ? (
              <Section title={t('Ready-made')} footer={t('Tap to add one. Rename it afterwards, or use “Add station” for one with your own name.')}>
                <div className="s-presets">
                  {presets.map((name) => (
                    <ActionButton key={name} title={name} label={t('Add %@', name)} icon="plus" kind="plain" pending={runner.isPending(`add-${name}`)} disabled={runner.pending.size > 0} onClick={() => void runner.run(`add-${name}`, () => add(name), t('%@ added', name))} testId={`preset-${name}`} />
                  ))}
                </div>
              </Section>
            ) : null}
            {open?.kind === 'add' ? (
              <NameSheet title={t('New station')} label={t('Name, e.g. Grill')} confirm={t('Add')} start="" hint={t('The name staff see on tickets and on the station’s screen.')} send={add} done={(label) => runner.confirm(t('%@ added', label))} onClose={close} />
            ) : null}
            {open?.kind === 'rename' ? (
              <NameSheet title={t('Rename station')} label={t('Name')} confirm={t('Save')} start={open.station.label} send={(label) => owner.command('config.updateStation', { stationId: open.station.id, label })} done={(label) => runner.confirm(t('Renamed to %@', label))} onClose={close} />
            ) : null}
            {open?.kind === 'remove' ? (
              <RemoveSheet
                station={open.station}
                others={stations.length > 1}
                move={() => setOpen({ kind: 'move', station: open.station, hides: true })}
                done={() => runner.confirm(t('%@ removed', open.station.label))}
                onClose={close}
              />
            ) : null}
            {open?.kind === 'move' ? <MoveSheet station={open.station} hides={open.hides} stations={stations} done={(message) => runner.confirm(message)} onClose={close} /> : null}
          </>
        );
      }}
    </Screen>
  );
}

/** Refused for work that is still there: these are answered by moving it. */
const STILL_NEEDED = new Set(['STATION_HAS_OPEN_WORK', 'STATION_IN_ROUTING']);

const hide = (owner: ReturnType<typeof useOwner>, station: Station) => owner.command('config.updateStation', { stationId: station.id, active: false });

function RemoveSheet({ station, others, move, done, onClose }: { station: Station; others: boolean; move: () => void; done: () => void; onClose: () => void }) {
  const owner = useOwner();
  const [needed, setNeeded] = useState(false);
  const act = async () => {
    try {
      await hide(owner, station);
    } catch (error) {
      setNeeded(others && error instanceof ApiError && STILL_NEEDED.has(error.code));
      throw error;
    }
  };
  return (
    <ConfirmSheet
      title={t('Remove this station?')}
      message={t('Its screen stops receiving tickets. Work that is still open there has to go to another station first.')}
      confirm={t('Remove %@', station.label)}
      cancel={t('Keep it')}
      instead={needed ? { title: t('Move its work…'), go: move, testId: 'remove-move' } : null}
      act={act}
      done={done}
      onClose={onClose}
    />
  );
}

/** What a station still has to do goes to another one. With `hides`, the station is removed right after. */
function MoveSheet({ station, stations, hides, done, onClose }: { station: Station; stations: Station[]; hides: boolean; done: (message: string) => void; onClose: () => void }) {
  const owner = useOwner();
  const runner = useActions();
  const others = stations.filter((s) => s.id !== station.id);
  const [to, setTo] = useState(others.length === 1 ? (others[0]?.id ?? '') : '');
  const [future, setFuture] = useState(hides);
  // Moved, but then not removed: trying again only removes, it does not move twice.
  const [moved, setMoved] = useState<string | null>(null);
  const target = others.find((s) => s.id === to);
  const submit = async () => {
    if (!target) return false;
    let said = moved;
    const ok = await runner.run('move', async () => {
      if (said === null) {
        const { result } = await owner.command('config.moveStationWork', { fromStationId: station.id, toStationId: target.id, futureOrders: future || hides });
        said = movedText(station.label, target.label, Number(result?.portions ?? 0), future || hides);
        setMoved(said);
      }
      if (hides) await hide(owner, station);
    });
    if (ok && said !== null) done(hides ? `${said} ${t('%@ is removed.', station.label)}` : said);
    return ok;
  };
  return (
    <FormSheet title={t('Move the work of %@', station.label)} confirm={hides ? t('Move and remove') : t('Move work')} disabled={!target} runner={runner} submit={submit} onClose={onClose} testId="move-station-sheet">
      <p className="quiet">{t('Everything %@ still has to do goes to the other station. Portions already started stay started, and stock doesn’t change.', station.label)}</p>
      <Field label={t('Move it to')}>
        {(id) => <Select id={id} value={to} onChange={setTo} options={[...(others.length === 1 ? [] : [{ value: '', label: t('Choose a station') }]), ...others.map((s) => ({ value: s.id, label: s.label }))]} testId="move-to" />}
      </Field>
      {hides ? (
        <p>{t('New orders go there too, because %@ is removed.', station.label)}</p>
      ) : (
        <div>
          <Switch label={t('Send new orders there too')} checked={future} onChange={setFuture} testId="move-future" />
          <p className="o-note">{future ? t('Every dish of %@ goes to the other station from now on.', station.label) : t('Only what is open now is moved. New orders still go to %@.', station.label)}</p>
        </div>
      )}
    </FormSheet>
  );
}

function NameSheet({ title, label, confirm, start, hint, send, done, onClose }: { title: string; label: string; confirm: string; start: string; hint?: string; send: (name: string) => Promise<unknown>; done: (name: string) => void; onClose: () => void }) {
  const runner = useActions();
  const [name, setName] = useState(start);
  const wanted = name.trim();
  const submit = async () => {
    const ok = await runner.run('name', () => send(wanted));
    if (ok) done(wanted);
    return ok;
  };
  return (
    <FormSheet title={title} confirm={confirm} disabled={!wanted} runner={runner} submit={submit} onClose={onClose} testId="station-sheet">
      <TextField label={label} value={name} onChange={setName} hint={hint} maxLength={60} testId="station-name" />
    </FormSheet>
  );
}
