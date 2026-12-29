import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { EscalationCorrelationPanel, ESCALATION_X_ACCOUNTS } from '@/components/EscalationCorrelationPanel';
import { WhosMonitoringPanel } from '@/components/WhosMonitoringPanel';
import { fetchEscalationXFeed } from '@/services/escalation-x-feed';
import { fetchMonitoringFeed } from '@/services/monitoring-x-feed';
import { initTestI18n } from './helpers/i18n.mts';

vi.mock('@/services/escalation-x-feed', () => ({ fetchEscalationXFeed: vi.fn(), X_FEED_POLL_INTERVAL_MS: 60_000 }));
vi.mock('@/services/monitoring-x-feed', () => ({ fetchMonitoringFeed: vi.fn() }));

beforeAll(initTestI18n);
afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('provides direct links without any X polling, pagination or live badges when paused', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('__X_FEEDS_PAUSED__', true);
  const tracker = new EscalationCorrelationPanel();
  const search = new WhosMonitoringPanel();
  try {
    for (const panel of [tracker, search]) {
      const el = panel.getElement();
      document.body.append(el);
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 50, 320, 480));
      panel.notifyConnected();
      expect(el.textContent).toContain('Live updates paused');
      expect(el.querySelector('.escalation-x-live, .monitor-feed-refresh, .escalation-x-error')).toBeNull();
      el.querySelector('.panel-content')!.dispatchEvent(new Event('scroll'));
    }
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(180_000);
    expect(fetchEscalationXFeed).not.toHaveBeenCalled();
    expect(fetchMonitoringFeed).not.toHaveBeenCalled();
    const profiles = [...tracker.getElement().querySelectorAll<HTMLAnchorElement>('.monitor-x-directory a')];
    expect(profiles.map(a => a.href)).toEqual(ESCALATION_X_ACCOUNTS.map(({ handle }) => 'https://x.com/' + handle));
    const link = search.getElement().querySelector<HTMLAnchorElement>('.monitor-x-directory a')!;
    const url = new URL(link.href);
    expect(url.origin + url.pathname).toBe('https://x.com/search');
    expect(url.searchParams.get('q')).toContain('monitoring min_faves:49');
    expect(url.searchParams.get('q')).toContain('-soccer');
    for (const a of [...profiles, link]) {
      expect(a.target).toBe('_blank');
      expect(a.rel).toBe('noopener noreferrer');
    }
  } finally {
    tracker.destroy();
    search.destroy();
  }
});
