import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import Icon from '../shared/Icon.jsx';
import InputRecordingConsent from '../shared/InputRecordingConsent.jsx';
import Desktop from './Desktop.jsx';
import { fitDesktop } from './desktopClient.js';
import StateArt from './StateArt.jsx';
import useSession from './useSession.js';
import './styles.css';

function formatTime(seconds) {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

function formatCode(code) {
  return code.match(/.{4}/g).join('-');
}

function ResultPanel({ summary, copy }) {
  const [showGuide, setShowGuide] = useState(false);
  const touchStart = useRef(null);
  const pagesId = useId();

  function finishSwipe(event) {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start || event.touches.length || event.changedTouches.length !== 1) return;
    const end = event.changedTouches[0];
    const dx = end.clientX - start.clientX;
    const dy = end.clientY - start.clientY;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.5) setShowGuide(dx < 0);
  }

  return (
    <section className="experience__stage" aria-label={copy.title}>
      <div className="experience__screen result-panel">
        <div
          id={pagesId}
          className="result-panel__pages"
          data-guide={showGuide}
          onTouchStart={event => { touchStart.current = event.touches.length === 1 ? event.touches[0] : null; }}
          onTouchEnd={finishSwipe}
          onTouchCancel={() => { touchStart.current = null; }}
        >
          <div className="experience__result" inert={showGuide} aria-hidden={showGuide}>
            <ResultSummary summary={summary} copy={copy} />
          </div>
          <div className="result-guide" inert={!showGuide} aria-hidden={!showGuide}>
            <SafetyGuide copy={copy.guide} />
          </div>
        </div>
        <button
          type="button"
          className="result-panel__switch"
          aria-controls={pagesId}
          onClick={() => setShowGuide(!showGuide)}
          onKeyDown={event => {
            if (event.key === 'ArrowRight') setShowGuide(true);
            if (event.key === 'ArrowLeft') setShowGuide(false);
          }}
        >
          {showGuide && <Icon name="back" size={16} />}
          {showGuide ? copy.backToResult : copy.showGuide}
          {!showGuide && <Icon name="arrow" size={16} />}
        </button>
        <span className="result-panel__announcement" role="status">{showGuide ? copy.guide.title : copy.title}</span>
      </div>
    </section>
  );
}

function ResultSummary({ summary, copy }) {
  const { total, max, endingId } = summary;
  const ending = copy.endings[endingId];
  return (
    <>
      <div className="experience__score">
        <svg viewBox="0 0 180 180" fill="none" aria-hidden="true">
          <circle cx="90" cy="90" r="85" stroke="#ffffff1f" strokeWidth="6" />
          <circle cx="90" cy="90" r="85" stroke="currentColor" strokeWidth="6"
            pathLength={max} strokeDasharray={`${total} ${max}`} transform="rotate(-90 90 90)" />
        </svg>
        <span>{copy.score}</span>
        <strong>{total} <small>/ {max}</small></strong>
      </div>
      <div className="experience__ending">
        <p className="experience__eyebrow">{copy.ending} {endingId.slice(-2)}</p>
        <h2>{ending.title}</h2>
        <p>{ending.description}</p>
      </div>
    </>
  );
}

function SafetyGuide({ copy }) {
  return (
    <>
      <h2>{copy.title}</h2>
      <div className="result-guide__topics">
        {['keylogger', 'ransomware'].map(key => (
          <div key={key}>
            <h3><Icon name={key === 'keylogger' ? 'keyboard' : 'lock'} size={20} />{copy[key].title}</h3>
            <dl>
              <dt>{copy.prevent}</dt><dd>{copy[key].prevent}</dd>
              <dt>{copy.respond}</dt><dd>{copy[key].respond}</dd>
            </dl>
          </div>
        ))}
      </div>
      <p><Icon name="shield" size={16} />{copy.report} <strong>{copy.helpline}</strong></p>
    </>
  );
}

function ConfirmAction({ title, message, cancel, confirm, onConfirm, children, className, disabled }) {
  const dialog = useRef(null);
  const label = useId();
  function accept() {
    dialog.current.close();
    onConfirm();
  }
  return (
    <>
      <button type="button" className={className} disabled={disabled} aria-haspopup="dialog" onClick={() => dialog.current.showModal()}>
        {children}
      </button>
      <dialog ref={dialog} className="experience__confirm" aria-labelledby={label} aria-describedby={label + '-note'}>
        <h2 id={label}>{title}</h2>
        <p id={label + '-note'}>{message}</p>
        <form method="dialog" className="experience__actions">
          <button className="action-button experience__button experience__button--secondary">{cancel}</button>
          <button type="button" className="action-button experience__button" disabled={disabled} onClick={accept}>{confirm}</button>
        </form>
      </dialog>
    </>
  );
}

function PairingDialog({ pairing, copy, notice, onClose, onShowCode }) {
  const { status, code, seconds, issuing, expired, reissue, issue } = pairing;
  const dialog = useRef(null);
  const heading = useRef(null);
  const label = useId();
  const [confirming, setConfirming] = useState(true);
  const result = !confirming && !issuing && (code || expired);
  const canIssue = !issuing && status === 'not_submitted';
  const title = result ? (code ? copy.codeTitle : copy.expired) : (reissue ? copy.replaceTitle : copy.issueTitle);
  const message = result ? copy.afterExpiry : (reissue ? copy.replaceNote : copy.issueNote);

  useLayoutEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  useLayoutEffect(() => {
    heading.current.focus();
  }, [title]);

  function confirm() {
    setConfirming(false);
    issue();
  }

  return (
    <dialog
      ref={dialog}
      className="experience__confirm pairing__dialog"
      aria-labelledby={label}
      aria-describedby={label + '-note'}
      onCancel={onClose}
    >
      <h2 ref={heading} id={label} tabIndex={-1}>{title}</h2>
      {result && code ? (
        <>
          <button type="button" className="pairing__close" aria-label={copy.close} onClick={onClose}>×</button>
          <div className="pairing__result">
            <output className="pairing__code" aria-label={copy.code}>{formatCode(code)}</output>
            <span className="pairing__time" role="timer">
              {copy.time} <strong>{formatTime(seconds).padStart(5, '0')}</strong>
            </span>
          </div>
          <ol className="pairing__steps" id={label + '-note'}>
            {copy.codeSteps.map(step => <li key={step}>{step}</li>)}
          </ol>
        </>
      ) : <p id={label + '-note'}>{message}</p>}
      {notice && <div className="pairing__notice" role="alert">{notice}</div>}
      <div className="experience__actions">
        {result ? (
          <>
            <button type="button" className="action-button experience__button experience__button--secondary" disabled={!canIssue} onClick={() => setConfirming(true)}>
              {copy.replace}
            </button>
            <button type="button" className="action-button experience__button" onClick={code ? onShowCode : onClose}>
              {code ? copy.showCode : copy.close}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="action-button experience__button experience__button--secondary" onClick={onClose}>
              {issuing ? copy.close : copy.cancel}
            </button>
            <button type="button" className="action-button experience__button" disabled={!canIssue} onClick={confirm}>
              {issuing ? copy.issuing : reissue ? copy.replace : copy.issue}
            </button>
          </>
        )}
      </div>
    </dialog>
  );
}

function PairingControl({ pairing, copy, resultCopy }) {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const { status, code, seconds, issuing, expired, reissue, error, summary } = pairing;
  useEffect(() => {
    if (!code) setExpanded(false);
  }, [code]);
  if (status === 'submitted') {
    return (
      <span className="pairing pairing--saved" role="status">
        <span><Icon name="shield" />{copy.submitted}</span>
        {summary && (
          <strong>
            {resultCopy.score} {summary.total} / {summary.max} · {resultCopy.ending} {summary.endingId.slice(-2)} {resultCopy.endings[summary.endingId].title}
          </strong>
        )}
      </span>
    );
  }
  if (status === 'unsupported' || error === 'unsupported' || error === 'inactive') {
    return <span className="pairing" role="status">{copy.disabled}</span>;
  }
  const label = code ? (expanded ? copy.hide : copy.view) : reissue ? copy.replace : copy.issue;
  const notice = status === 'unavailable' ? copy.retrying : error && copy[error];
  return (
    <div className="pairing">
      {expired && !issuing && <span role="status">{copy.expired}</span>}
      {code && expanded && (
        <span className="pairing__inline">
          <span className="pairing__code">{formatCode(code)}</span>
          <span className="pairing__time" role="timer" aria-label={copy.time}>{formatTime(seconds)}</span>
        </span>
      )}
      <button
        type="button"
        className="pairing__button"
        aria-haspopup={code ? undefined : 'dialog'}
        aria-expanded={code ? expanded : undefined}
        disabled={issuing || (!code && status !== 'not_submitted')}
        onClick={() => code ? setExpanded(!expanded) : setOpen(true)}
      >
        {reissue && !code && <Icon name="retry" size={15} />}
        {issuing ? copy.issuing : label}
      </button>
      {code && expanded && (
        <button type="button" className="pairing__button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
          {copy.replace}
        </button>
      )}
      {open && (
        <PairingDialog
          pairing={pairing}
          copy={copy}
          notice={notice}
          onClose={() => setOpen(false)}
          onShowCode={() => { setExpanded(true); setOpen(false); }}
        />
      )}
      {!open && notice && <span className="pairing__notice" role="alert">{notice}</span>}
    </div>
  );
}

export default function ExperiencePage({ copy, consentCopy, requiresRecordingConsent = true, onBack }) {
  const {
    phase, remaining, csrfToken, leaseId, failure, canBegin, restarting, pairing, resultSubmission, resultSummary, resultReason,
    needsConsent, needsConnection, desktopAllowed, desktopReplaced, onDesktopReplaced,
    confirmConsent, connectDesktop, endSession, retry,
  } = useSession({ requiresRecordingConsent });
  const [consentOpen, setConsentOpen] = useState(false);
  const [connection, setConnection] = useState('connecting');
  const screenRef = useRef(null);
  const active = phase === 'active';
  const showDesktop = desktopAllowed;
  const canOpenConsent = needsConsent || canBegin;
  const canConfirm = Boolean(csrfToken) && canOpenConsent;
  const canRetry = phase === 'serviceUnavailable';
  const startLabel = restarting ? copy.startAgain : copy.startVm;

  let screenPhase = phase;
  if (needsConsent) screenPhase = 'consent';
  else if (needsConnection) screenPhase = desktopReplaced ? 'replaced' : 'connectionReady';
  else if (showDesktop && connection !== 'connected') screenPhase = connection;
  const inGame = screenPhase === 'active';
  const submitted = pairing.status === 'submitted';
  const unsaved = pairing.status === 'not_submitted';
  let title = needsConsent ? consentCopy.required : copy[screenPhase];
  let help = needsConsent ? consentCopy.beforeConnection : copy.help[screenPhase];
  if (resultSubmission && (screenPhase === 'resultSaved' || screenPhase === 'resultInterrupted') &&
      ['USER_ENDED', 'SESSION_EXPIRED'].includes(resultReason)) {
    title = resultReason === 'SESSION_EXPIRED' ? copy.expired : copy.pairing.ended;
    help = copy.help.resultSaved;
  } else if (inGame) {
    if (submitted) help = copy.pairing.review;
    else if (pairing.error === 'inactive' || pairing.error === 'unsupported') help = copy.pairing[pairing.error];
    else if (pairing.status !== 'not_submitted') help = copy.pairing[pairing.status];
    else help = pairing.expired ? copy.pairing.afterExpiry : copy.pairing.instructions;
  }

  useLayoutEffect(() => {
    if (screenPhase === 'active') return fitDesktop(screenRef.current);
  }, [screenPhase, leaseId]);

  useEffect(() => {
    if (!showDesktop) setConnection('connecting');
  }, [showDesktop]);

  function handleConfirm() {
    if (!canConfirm) return;
    setConsentOpen(false);
    confirmConsent();
  }

  const practiceNote = (
    <p className="experience__note"><Icon name="shield" size={15} />{copy.practiceOnly}</p>
  );

  return (
    <main className={resultSummary ? 'experience container experience--result' : 'experience container'} aria-labelledby="experience-title">
      <button className="experience__back" type="button" onClick={onBack}>
        <Icon name="back" size={16} />{copy.back}
      </button>
      <div className="experience__intro">
        <p className="experience__eyebrow">{resultSummary ? copy.result.eyebrow : copy.eyebrow}</p>
        <h1 id="experience-title">{resultSummary ? title : copy.title}</h1>
        {!resultSummary && <p>{inGame ? copy.pairing.intro : copy.description}</p>}
      </div>

      {resultSummary ? (
        <ResultPanel summary={resultSummary} copy={copy.result} />
      ) : (
        <section className="experience__stage" aria-label={copy.screenTitle}>
          <div className={inGame ? 'experience__toolbar experience__toolbar--game' : 'experience__toolbar'}>
            <span className="experience__screen-title">
              <Icon name="monitor" size={19} />{copy.screenTitle}
            </span>
            {inGame ? <PairingControl key={leaseId} pairing={pairing} copy={copy.pairing} resultCopy={copy.result} /> : practiceNote}
            {active && (
              <strong className="experience__timer">
                <Icon name="clock" size={16} />{copy.remaining} {formatTime(remaining)}
              </strong>
            )}
          </div>
          <div className="experience__screen" ref={screenRef}>
            {showDesktop && (
              <Desktop
                key={leaseId}
                leaseId={leaseId}
                csrfToken={csrfToken}
                onConnection={setConnection}
                onReplaced={onDesktopReplaced}
              />
            )}
            {screenPhase !== 'active' && (
              <div className={showDesktop ? 'experience__desktop-overlay' : 'experience__placeholder'}>
                <StateArt phase={screenPhase} />
                <strong>{title}</strong>
              </div>
            )}
          </div>
        </section>
      )}

      <div className={inGame ? 'experience__controls experience__controls--game' : 'experience__controls'}>
        <p className="experience__status" role="status" aria-atomic="true">
          {resultSummary && <Icon name="shield" size={20} />}
          {inGame && <strong>{copy.active} · </strong>}
          {resultSubmission && <strong>{copy.pairing.finished[resultSubmission]} </strong>}
          <span>{help}</span>
        </p>
        {active && <p className="experience__visibility-note">{copy.hiddenSessionNotice}</p>}
        {failure && (
          <p className="experience__error" role="alert">
            <Icon name="error" size={17} />{copy[failure]}
          </p>
        )}
        {(canOpenConsent || needsConnection || active || canRetry) && (
          <div className="experience__actions">
            {canOpenConsent && (
              <button
                className="action-button experience__button"
                type="button"
                onClick={requiresRecordingConsent ? () => setConsentOpen(true) : confirmConsent}
                disabled={!requiresRecordingConsent && !canConfirm}
              >
                <Icon name={restarting ? 'retry' : 'monitor'} size={19} />
                {needsConsent ? consentCopy.connect : startLabel}
                {canBegin && !restarting && <Icon name="arrow" />}
              </button>
            )}
            {needsConnection && (
              <button
                className="action-button experience__button"
                type="button"
                onClick={connectDesktop}
                disabled={!csrfToken}
              >
                <Icon name="monitor" size={19} />{desktopReplaced ? copy.reconnectHere : copy.connectVm}
              </button>
            )}
            {active && submitted && (
              <button
                className="action-button experience__button experience__button--secondary"
                type="button"
                onClick={endSession}
              >
                <Icon name="stop" size={19} />{copy.endVm}
              </button>
            )}
            {active && !submitted && (
              <ConfirmAction
                key={leaseId}
                className="action-button experience__button experience__button--secondary"
                title={unsaved ? copy.pairing.endUnsavedTitle : copy.pairing.endTitle}
                message={unsaved ? copy.pairing.endUnsubmitted : copy.pairing.endUnknown}
                cancel={copy.pairing.backToGame}
                confirm={unsaved ? copy.pairing.endUnsaved : copy.pairing.endAnyway}
                onConfirm={endSession}
              >
                <Icon name="stop" size={19} />{copy.endVm}
              </ConfirmAction>
            )}
            {canRetry && (
              <button className="action-button experience__button" type="button" onClick={retry}>
                <Icon name="retry" size={19} />{copy.retry}
              </button>
            )}
          </div>
        )}
        {!resultSummary && practiceNote}
        {screenPhase === 'active' && <p className="experience__touch">{copy.touch}</p>}
      </div>
      {requiresRecordingConsent && consentOpen && (
        <InputRecordingConsent
          key={needsConsent ? leaseId : 'start'}
          copy={consentCopy}
          confirmLabel={needsConsent ? consentCopy.connect : consentCopy.start}
          onConfirm={handleConfirm}
          onCancel={() => setConsentOpen(false)}
          canConfirm={canConfirm}
          notice={canConfirm ? undefined : title}
        />
      )}
    </main>
  );
}
