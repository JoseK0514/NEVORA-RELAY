// The shape of an owner screen before its content is there. It is built from the same rows, cards
// and headings as the content itself, so what arrives takes the place of what was drawn for it.
import { Bar, Loading } from '../ui/wait.tsx';

/** One part of a screen: a card with rows under an optional heading, or something of its own. */
export interface Part {
  as?: 'rows' | 'facts' | 'entries' | 'search' | 'figures' | 'stock' | 'line';
  title?: boolean;
  rows?: number;
  icon?: boolean;
  /** Lines of quieter words under each row's title. */
  detail?: 0 | 1 | 2;
  /** Something at the end of each row: a number, a state, a chevron. */
  end?: boolean;
  foot?: boolean;
}

/** Widths that differ from row to row as words do, the same ones each time. */
const WIDTHS = ['46%', '34%', '52%', '40%', '30%', '48%'];
const width = (row: number) => WIDTHS[row % WIDTHS.length] ?? '40%';

function Rows({ rows = 3, icon = false, detail = 0, end = false, as }: Part) {
  return Array.from({ length: rows }, (_, row) => {
    if (as === 'facts') {
      return (
        // biome-ignore lint/suspicious/noArrayIndexKey: drawn once, never reordered
        <div className="d-fact" key={row}>
          <Bar width="7em" />
          <Bar width="5em" />
        </div>
      );
    }
    return (
      // biome-ignore lint/suspicious/noArrayIndexKey: drawn once, never reordered
      <div className={as === 'entries' ? 'o-row d-stack' : 'o-row'} key={row}>
        {icon ? <span className="o-icon sk-icon" /> : null}
        <span className="o-words">
          <span className="o-row-title">
            <Bar width={width(row)} />
          </span>
          {Array.from({ length: detail }, (_, line) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: drawn once, never reordered
            <span className="o-row-detail" key={line}>
              <Bar width={width(row + line + 2)} />
            </span>
          ))}
        </span>
        {end ? (
          <span className="o-value">
            <Bar width="2.4em" />
          </span>
        ) : null}
      </div>
    );
  });
}

function Shape({ part }: { part: Part }) {
  switch (part.as) {
    case 'search':
      return (
        <div className="s-tools">
          <div className="sk-field o-search-room" />
          <div className="sk-field s-segments" />
        </div>
      );
    case 'line':
      return (
        <div className="s-progress">
          <p>
            <Bar width="14em" />
          </p>
          <div className="s-bar">
            <span />
          </div>
        </div>
      );
    case 'figures':
      return (
        <div className="o-section">
          <div className="o-card">
            <div className="s-summary">
              <div className="s-figures">
                {['4em', '5em', '4.4em'].map((label) => (
                  <dl key={label}>
                    <dt>
                      <Bar width={label} />
                    </dt>
                    <dd>
                      <Bar width="70%" />
                    </dd>
                  </dl>
                ))}
              </div>
              <p>
                <Bar width="5em" />
              </p>
              <div className="sk-field sk-actions" />
              <p>
                <Bar width="15em" />
              </p>
            </div>
          </div>
        </div>
      );
    case 'stock':
      return (
        <div className="o-section">
          <div className="o-card s-stock-list">
            <div className="s-stock s-stock-head">
              <Bar width="6em" />
            </div>
            <ul>
              {Array.from({ length: part.rows ?? 6 }, (_, row) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: drawn once, never reordered
                <li key={row}>
                  <div className="s-stock">
                    <span className="s-stock-name">
                      <Bar width={width(row)} />
                    </span>
                    {['3.2em', '2.6em', '3.2em'].map((cell, index) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: drawn once, never reordered
                      <span className="s-cell" key={index}>
                        <span className="s-cell-label">
                          <Bar width="4em" />
                        </span>
                        <span>
                          <span className="s-number">
                            <Bar width={cell} />
                          </span>
                          <span className="s-unit" />
                        </span>
                      </span>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      );
    default:
      return (
        <div className="o-section">
          {part.title ? (
            <h2>
              <Bar width="9em" />
            </h2>
          ) : null}
          <div className="o-card">
            <Rows {...part} />
          </div>
          {part.foot ? (
            <p className="o-foot">
              <Bar width="80%" />
            </p>
          ) : null}
        </div>
      );
  }
}

const PLAIN: Part[] = [{ rows: 5, detail: 1 }];

/** Nothing of it is read aloud but "Loading": it stands for words that are not known yet. */
export function Skeleton({ parts = PLAIN }: { parts?: Part[] }) {
  return (
    <Loading className="o-body o-loading">
      {parts.map((part, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: drawn once, never reordered
        <div className="sk-part" aria-hidden="true" key={index}>
          <Shape part={part} />
        </div>
      ))}
    </Loading>
  );
}

/** Rows alone, inside a card that is already there. */
export function SkeletonRows(part: Part) {
  return (
    <Loading className="o-loading">
      <div aria-hidden="true">
        <Rows {...part} />
      </div>
    </Loading>
  );
}
