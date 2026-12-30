"""End-to-end checks against the project's pre-ship checklist.

Run:  node build.mjs && python3 tests/e2e.py
Serves dist/ at the site root with a mock of the Worker API (/api/*), freezes the clock at
17 Dec 2026, and blocks every request that isn't to the local server. Also replays the move
from the old "קבועים" app: build the old app with OLD_DIST=/path/to/old/dist to include it.
"""
import datetime as dt
import functools
import http.server
import json
import os
import re
import shutil
import socketserver
import sys
import tempfile
import threading
from urllib.parse import unquote
from zoneinfo import ZoneInfo

from playwright.sync_api import sync_playwright, expect

HERE = os.path.dirname(os.path.abspath(__file__))
DIST = os.path.join(HERE, '..', 'dist')
OLD_DIST = os.environ.get('OLD_DIST')
SHOTS = os.environ.get('SHOTS', os.path.join(HERE, '..', 'screenshots'))
os.makedirs(SHOTS, exist_ok=True)
NOW = dt.datetime(2026, 12, 17, 10, 0, tzinfo=ZoneInfo('Asia/Jerusalem'))
CODE = 'רימון-2027'

results = []


def check(label, actual, expected):
    ok = actual == expected
    results.append(ok)
    print(('PASS ' if ok else 'FAIL ') + f'{label}: got {actual!r}' + ('' if ok else f', expected {expected!r}'))


# ---------- mock Notion data, as the Worker returns it ----------

def task(i, title, status='לא התחיל', category='ספקים מרכזיים', deadline='', priority='בינונית', owner='שנינו', notes=''):
    pid = f'438b75a6-49ed-81{i:02d}-a929-cf7ecd23232c'
    return dict(id=pid, title=title, status=status, category=category, deadline=deadline, priority=priority,
                owner=owner, notes=notes, url=f'https://www.notion.so/{pid.replace("-", "")}')


def make_tasks():
    rows = [
        ('לסגור אולם', 'בוצע', 'ספקים מרכזיים', '2026-11-01', 'גבוהה', 'שנינו'),
        ('לסגור DJ', 'בוצע', 'מוזיקה', '2026-11-20', 'גבוהה', 'חתן'),
        ('לסגור צלם', 'בוצע', 'צילום', '2026-12-01', 'גבוהה', 'שנינו'),
        ('לסגור תקציב כולל וחלוקה בין המשפחות', 'בתהליך', 'תקציב ותשלומים', '2026-12-10', 'גבוהה', 'שנינו'),
        ('לברר עם הכלה את התוכנית שלה לאיפור ושיער', 'לא התחיל', 'לבוש ומראה', '2026-12-15', 'גבוהה', 'חתן'),
        ('לבחור ולסגור רב מסדר קידושין', 'לא התחיל', 'רבנות וטקס', '2026-12-20', 'גבוהה', 'שנינו'),
        ('לסגור שמלת כלה (קנייה/השכרה/תפירה)', 'ממתין למישהו', 'לבוש ומראה', '2026-12-25', 'גבוהה', 'כלה'),
        ('לפתוח תיק נישואין ברבנות ירושלים', 'לא התחיל', 'רבנות וטקס', '2027-01-05', 'גבוהה', 'שנינו'),
        ('לסגור מאפרת ומעצבת שיער לכלה', 'לא התחיל', 'לבוש ומראה', '2027-01-08', 'גבוהה', 'כלה'),
        ('לסגור מעצב/ת ופרחים', 'לא התחיל', 'עיצוב ופרחים', '2027-01-10', 'גבוהה', 'שנינו'),
        ('להכין רשימת מוזמנים מאוחדת', 'לא התחיל', 'אורחים והזמנות', '2027-01-12', 'גבוהה', 'שנינו'),
        ('לסגור צלם מגנטים', 'לא התחיל', 'צילום', '2027-01-14', 'גבוהה', 'חתן'),
        ('להזמין הזמנות', 'לא התחיל', 'אורחים והזמנות', '2027-02-01', 'בינונית', 'כלה'),
        ('לקנות טבעות', 'לא התחיל', 'קניות', '2027-02-10', 'גבוהה', 'חתן'),
        ('לתכנן ירח דבש', 'לא התחיל', 'ירח דבש', '2027-02-15', 'נמוכה', 'שנינו'),
        ('סידורי הושבה', 'לא התחיל', 'הושבה', '2027-03-15', 'גבוהה', 'שנינו'),
        ('לקבוע ניסיון איפור', 'לא התחיל', 'לבוש ומראה', '2027-02-20', 'בינונית', 'כלה'),
        ('חליפה לחתן', 'לא התחיל', 'לבוש ומראה', '2027-02-01', 'בינונית', 'חתן'),
        ('לסדר הסעות', 'לא התחיל', 'הסעות ולינה', '2027-03-01', 'בינונית', 'הורי החתן'),
        ('שבע ברכות: לשבץ מארחים', 'לא התחיל', 'שבע ברכות', '2027-03-10', 'בינונית', 'שנינו'),
        ('ללמוד את קריאת הפרשה', 'בתהליך', 'אירועים לפני החתונה', '2027-03-20', 'גבוהה', 'חתן'),
        ('לקנות נעליים', 'לא התחיל', 'קניות', '', 'נמוכה', 'כלה'),
        ('אלבום תמונות', 'לא רלוונטי', 'אחרי החתונה', '2027-05-01', 'נמוכה', 'שנינו'),
        ('תודה לספקים', 'לא התחיל', 'אחרי החתונה', '2027-04-15', 'נמוכה', 'שנינו'),
    ]
    out = [task(i, *r) for i, r in enumerate(rows)]
    out[5]['notes'] = 'לשאול את הרב של הקהילה\nולבדוק תאריך פנוי'
    return out


VENDORS = [
    dict(id='v1', name='אולם הגפן', type='אולם', contract='חוזה חתום', contact='משה', phone='050-1234567', email='',
         total=95000, paid=20000, deposit=20000, nextPayment='2027-01-15', notes='', url='https://www.notion.so/v1'),
    dict(id='v2', name='DJ רון', type='מוזיקה', contract='חוזה חתום', contact='', phone='052-7654321', email='',
         total=9000, paid=2000, deposit=None, nextPayment='', notes='', url='https://www.notion.so/v2'),
    dict(id='v3', name='פרחי השדה', type='עיצוב ופרחים', contract='הצעת מחיר', contact='', phone='', email='',
         total=14000, paid=None, deposit=None, nextPayment='', notes='', url='https://www.notion.so/v3'),
    dict(id='v4', name='צלם שנפסל', type='צילום', contract='נפסל', contact='', phone='', email='',
         total=None, paid=None, deposit=None, nextPayment='', notes='', url=''),
]

API = {'tasks': make_tasks(), 'posts': [], 'setup': True, 'gets': 0}


class Site(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      '.webmanifest': 'application/manifest+json', '.js': 'text/javascript'}

    def end_headers(self):
        if self.path.startswith('/version.json') or self.path in ('/', '/index.html', '/sw.js'):
            self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def log_message(self, *a):
        pass

    def _json(self, code, body):
        raw = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _auth(self):
        if not API['setup']:
            self._json(503, {'error': 'setup', 'missing': ['NOTION_TOKEN']})
            return False
        if unquote(self.headers.get('x-app-code', '')) != CODE:
            self._json(401, {'error': 'code'})
            return False
        return True

    def do_GET(self):
        if self.path.startswith('/api/'):
            if not self._auth():
                return
            if self.path == '/api/data':
                API['gets'] += 1
                return self._json(200, {'fetchedAt': NOW.isoformat(), 'tasks': API['tasks'], 'vendors': VENDORS})
            return self._json(404, {'error': 'not-found'})
        return super().do_GET()

    def do_POST(self):
        m = re.match(r'^/api/tasks/([0-9a-f-]+)/status$', self.path)
        if not m:
            return self._json(404, {'error': 'not-found'})
        if not self._auth():
            return
        body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))) or b'{}')
        API['posts'].append((m.group(1), body.get('status')))
        for t in API['tasks']:
            if t['id'] == m.group(1):
                t['status'] = body['status']
                return self._json(200, {'ok': True, 'task': t})
        return self._json(400, {'error': 'bad-id'})


def serve(directory):
    srv = socketserver.ThreadingTCPServer(('127.0.0.1', 0), functools.partial(Site, directory=directory))
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return f'http://127.0.0.1:{srv.server_address[1]}/'


def tid(page, t):
    return page.get_by_test_id(t)


def text(page, t):
    return ' '.join(tid(page, t).first.inner_text().split())


def rect(page, selector):
    return page.eval_on_selector(selector, 'e => { const r = e.getBoundingClientRect(); return {top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height, width: r.width}; }')


def swipe_back(page):
    page.evaluate("""() => {
      const el = document.getElementById('sub'); const r = el.getBoundingClientRect();
      const mk = (x) => new Touch({identifier: 1, target: el, clientX: x, clientY: 400});
      const fire = (type, x) => el.dispatchEvent(new TouchEvent(type, {touches: type === 'touchend' ? [] : [mk(x)], changedTouches: [mk(x)], bubbles: true, cancelable: true}));
      fire('touchstart', r.right - 6); for (let x = r.right - 20; x > r.right - 260; x -= 30) fire('touchmove', x); fire('touchend', r.right - 260);
    }""")


def layout_checks(page, w, h, tag):
    """Frame, safe areas, nothing hidden, only the content scrolls."""
    tb = rect(page, '.tabbar')
    check(f'[{tag}] tab bar locked to the bottom', round(tb['bottom']), h)
    check(f'[{tag}] top bar on screen', rect(page, '.topbar')['top'] >= 0, True)
    check(f'[{tag}] page itself never scrolls', page.evaluate('document.scrollingElement.scrollHeight <= innerHeight + 1'), True)
    check(f'[{tag}] no horizontal overflow', page.evaluate('document.documentElement.scrollWidth <= innerWidth'), True)
    pane_ok = page.eval_on_selector('#pane', 'e => getComputedStyle(e).overflowY === "auto" && e.scrollHeight > e.clientHeight')
    check(f'[{tag}] content pane scrolls', pane_ok, True)
    small = page.evaluate("""() => [...document.querySelectorAll('#pane button, #pane a, .tabbar button, .topbar button')]
        .filter(e => e.offsetParent && !e.closest('.bar-row'))
        .map(e => e.getBoundingClientRect()).filter(r => r.height < 40 || r.width < 40).length""")
    check(f'[{tag}] tap targets ≥ 40px', small, 0)


def main():
    site = tempfile.mkdtemp()
    shutil.copytree(DIST, site, dirs_exist_ok=True)
    url = serve(site)
    external = []

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])

        def new_ctx(base, **kw):
            opts = dict(viewport={'width': 393, 'height': 852}, device_scale_factor=2, timezone_id='Asia/Jerusalem',
                        locale='he-IL', is_mobile=True, has_touch=True)
            opts.update(kw)
            ctx = browser.new_context(**opts)

            def gate(route):
                if route.request.url.startswith(base):
                    route.continue_()
                else:
                    external.append(route.request.url)
                    route.abort()
            ctx.route('**/*', gate)
            ctx.add_init_script("""
              window.__badge = null;
              Object.defineProperty(navigator, 'setAppBadge', { value: (n) => { window.__badge = n; return Promise.resolve(); }, configurable: true });
              Object.defineProperty(navigator, 'clearAppBadge', { value: () => { window.__badge = 0; return Promise.resolve(); }, configurable: true });
            """)
            return ctx

        def open_page(ctx, base, path=''):
            page = ctx.new_page()
            page.clock.set_fixed_time(NOW)
            page.goto(base + path)
            expect(page.locator('#title')).not_to_be_empty(timeout=15000)
            return page

        # ================= the move from the old "קבועים" app =================
        if OLD_DIST:
            old_site = tempfile.mkdtemp()
            shutil.copytree(OLD_DIST, old_site, dirs_exist_ok=True)
            old_url = serve(old_site)
            octx = new_ctx(old_url)
            op = open_page(octx, old_url)
            op.evaluate("""() => {
              localStorage.setItem('fixedPayments:v2', JSON.stringify([{id:'a',name:'שכירות',amount:5000,frequency:'monthly',firstChargeDate:'2026-01-01',color:'#000',createdAt:'',updatedAt:''}]));
              localStorage.setItem('fixedPayments:theme', 'dark');
              localStorage.setItem('periodicPayments', '[]');
              localStorage.setItem('unrelated', 'keep');
            }""")
            op.reload()
            op.wait_for_function('navigator.serviceWorker.controller !== null', timeout=10000)
            check('old app running with its cache', 'fixed-costs' in op.evaluate('caches.keys()'), True)
            old_build = op.evaluate('window.BUILD_ID')
            # Deploy the new app at the same address, while the old one stays open.
            shutil.rmtree(old_site)
            shutil.copytree(DIST, old_site)
            # The old app (resumed from the background) can't reload by itself: its editor state starts as
            # "open", so it always thinks something is being edited. It shows its update button instead.
            op.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
            expect(op.locator('#update')).to_be_visible(timeout=5000)
            check('old app shows "new version · refresh"', op.locator('#update').inner_text(), 'גרסה חדשה · רענון')
            op.screenshot(path=f'{SHOTS}/00-old-app-update-button.png')
            with op.expect_navigation(timeout=15000):
                op.locator('#update button').click()
            op.wait_for_function('window.BUILD_ID !== undefined', timeout=10000)
            expect(tid(op, 'code-gate')).to_be_visible(timeout=10000)
            check('old app updated itself to the new one', op.evaluate('window.BUILD_ID') != old_build, True)
            keys = op.evaluate('Object.keys(localStorage).sort()')
            check('old data removed (fixedPayments:*, periodicPayments)', [k for k in keys if k.startswith('fixedPayments') or k == 'periodicPayments'], [])
            check('other keys left alone', 'unrelated' in keys, True)
            check('new keys use the wedding: prefix', all(k.startswith('wedding:') for k in keys if k != 'unrelated'), True)
            check('badge cleared on first run', op.evaluate('window.__badge'), 0)
            for _ in range(40):
                if op.evaluate('caches.keys()') == ['wedding-v1']:
                    break
                op.wait_for_timeout(250)
            check('old service worker cache deleted, new one in place', op.evaluate('caches.keys()'), ['wedding-v1'])
            check('old theme not carried over', op.evaluate('document.documentElement.dataset.theme || ""'), '')
            op.screenshot(path=f'{SHOTS}/00-after-update-from-old-app.png')
            octx.close()

            # Cold start: the old app opened fresh from the home screen gets the new app straight away.
            shutil.rmtree(old_site)
            shutil.copytree(OLD_DIST, old_site)
            octx = new_ctx(old_url)
            op = open_page(octx, old_url)
            op.wait_for_function('navigator.serviceWorker.controller !== null', timeout=10000)
            shutil.rmtree(old_site)
            shutil.copytree(DIST, old_site)
            op.close()
            op = open_page(octx, old_url)
            expect(tid(op, 'code-gate')).to_be_visible(timeout=10000)
            check('cold start of the old app opens the new one', op.title(), 'החתונה שלנו')
            octx.close()

        # ================= first open: access code =================
        ctx = new_ctx(url)
        page = open_page(ctx, url)

        # ---- 1. install as an app ----
        head = page.evaluate("""() => ({
          viewport: document.querySelector('meta[name=viewport]').content,
          capable: !!document.querySelector('meta[name=apple-mobile-web-app-capable][content=yes]') && !!document.querySelector('meta[name=mobile-web-app-capable][content=yes]'),
          appTitle: document.querySelector('meta[name=apple-mobile-web-app-title]').content,
          themes: [...document.querySelectorAll('meta[name=theme-color]')].map(m => m.media),
          touch: document.querySelector('link[rel=apple-touch-icon]').getAttribute('href'),
          lang: document.documentElement.lang, dir: document.documentElement.dir, title: document.title,
        })""")
        check('viewport', head['viewport'], 'width=device-width, initial-scale=1, viewport-fit=cover')
        check('web-app-capable metas', head['capable'], True)
        check('home screen title', head['appTitle'], 'החתונה')
        check('theme-color light + dark', head['themes'], ['(prefers-color-scheme: light)', '(prefers-color-scheme: dark)'])
        check('<html lang=he dir=rtl>', (head['lang'], head['dir']), ('he', 'rtl'))
        check('<title>', head['title'], 'החתונה שלנו')
        man = page.evaluate("fetch('/manifest.webmanifest').then(r => r.json())")
        check('manifest', (man['name'], man['short_name'], man['lang'], man['dir'], man['start_url'], man['display']),
              ('החתונה שלנו', 'החתונה', 'he', 'rtl', '/', 'standalone'))
        check('manifest 512px icon', any(i['sizes'] == '512x512' for i in man['icons']), True)
        sizes = page.evaluate("""async () => { const s = {}; for (const u of ['/icons/apple-touch-icon.png', '/icons/icon-512.png']) {
            const b = await (await fetch(u)).blob(); const i = await createImageBitmap(b); s[u] = [i.width, i.height]; } return s; }""")
        check('apple-touch-icon 180px', sizes['/icons/apple-touch-icon.png'], [180, 180])
        check('icon 512px', sizes['/icons/icon-512.png'], [512, 512])

        # ---- access code ----
        expect(tid(page, 'code-gate')).to_be_visible()
        check('code input 16px+ (no zoom on focus)', page.eval_on_selector('[data-testid=code-input]', 'e => parseFloat(getComputedStyle(e).fontSize) >= 16'), True)
        page.screenshot(path=f'{SHOTS}/01-code.png')
        tid(page, 'code-input').fill('wrong')
        tid(page, 'code-submit').click()
        expect(tid(page, 'code-error')).to_be_visible()
        check('wrong code → error', text(page, 'code-error'), 'הקוד לא נכון. נסו שוב.')
        tid(page, 'code-input').fill(CODE)
        tid(page, 'code-input').press('Enter')
        expect(tid(page, 'countdown')).to_be_visible(timeout=10000)

        # ---- overview ----
        check('countdown days', text(page, 'days-left'), '102')
        check('progress text', text(page, 'progress-text'), '3 מתוך 23 משימות')
        check('important done', text(page, 'stat-high'), '3 מתוך 15 משימות חשובות הושלמו')
        check('vendors signed', text(page, 'stat-vendors'), '2 ספקים סגורים · 1 בבדיקה')
        check('up next shows 5 + more', page.locator('[data-testid=up-next] .task-row').count(), 5)
        check('badge = open tasks overdue or due today', page.evaluate('window.__badge'), 2)
        check('sync line', text(page, 'sync').startswith('מעודכן מנושן'), True)
        check('numbers isolated LTR', page.eval_on_selector('[data-testid=days-left] bdi', 'e => e.dir'), 'ltr')
        check('tabular numbers', page.eval_on_selector('[data-testid=days-left] bdi', 'e => getComputedStyle(e).fontVariantNumeric'), 'tabular-nums')
        check('no double-tap zoom', page.evaluate("getComputedStyle(document.body).touchAction"), 'manipulation')
        page.screenshot(path=f'{SHOTS}/02-overview-393x852.png')
        layout_checks(page, 393, 852, '393×852 overview')

        # title tap scrolls to the top
        page.eval_on_selector('#pane', 'e => e.scrollTop = 400')
        page.click('#title')
        page.wait_for_function("document.getElementById('pane').scrollTop === 0", timeout=3000)
        check('title tap scrolls to top', page.eval_on_selector('#pane', 'e => e.scrollTop'), 0)

        # category bar → tasks of that topic
        page.locator('[data-action=go-category][data-category="לבוש ומראה"]').click()
        check('category opens tasks filtered', text(page, 'category-chip').startswith('נושא: לבוש ומראה'), True)
        check('only that topic', page.locator('#pane .task-row').count(), 5)
        tid(page, 'category-chip').click()

        # ---- tasks ----
        check('chip strip has no visible scrollbar', page.eval_on_selector('.chips', 'e => getComputedStyle(e).scrollbarWidth'), 'none')
        tid(page, 'filter-bride').click()
        check('bride filter', page.locator('#pane .task-row').count(), 5)
        tid(page, 'filter-open').click()
        page.screenshot(path=f'{SHOTS}/03-tasks.png')
        layout_checks(page, 393, 852, '393×852 tasks')

        rabbi = API['tasks'][5]
        page.eval_on_selector('#pane', 'e => e.scrollTop = 120')
        before = page.eval_on_selector('#pane', 'e => e.scrollTop')
        page.locator(f'[data-testid="task-{rabbi["id"]}"] .row-body').click()
        expect(tid(page, 'task-detail')).to_be_visible()
        check('task detail notes', 'לשאול את הרב' in page.inner_text('.notes'), True)
        check('open in Notion is a real link', page.eval_on_selector('.notion-link', 'e => e.tagName + " " + e.getAttribute("href").startsWith("https://www.notion.so/")'), 'A true')
        page.screenshot(path=f'{SHOTS}/04-task-detail.png')
        tid(page, 'mark-done').click()
        expect(page.locator('#toast.show')).to_be_visible()
        page.wait_for_function('document.getElementById("sync").textContent.startsWith("מעודכן")', timeout=5000)
        check('mark done reached the server', API['posts'][-1], (rabbi['id'], 'בוצע'))
        page.wait_for_timeout(300)
        tst, tb = rect(page, '#toast'), rect(page, '.tabbar')
        print('   toast', tst, 'tabbar', tb)
        check('toast sits above the tab bar', tst['bottom'] <= tb['top'], True)
        page.screenshot(path=f'{SHOTS}/05-done-toast.png')
        page.locator('#toast [data-action=toast-action]').click()
        page.wait_for_function(f'() => true', timeout=500)
        page.wait_for_timeout(500)
        check('undo sends the old status back', API['posts'][-1], (rabbi['id'], 'לא התחיל'))
        page.wait_for_timeout(350)
        swipe_back(page)
        expect(page.locator('#sub')).to_be_hidden(timeout=3000)
        check('swipe back closes the task', page.locator('#sub').is_hidden(), True)
        check('back keeps the scroll position', page.eval_on_selector('#pane', 'e => e.scrollTop'), before)

        # quick check from the list
        page.locator(f'[data-testid="task-{API["tasks"][7]["id"]}"] .check-btn').click()
        page.wait_for_timeout(600)
        check('check circle marks done', API['posts'][-1], (API['tasks'][7]['id'], 'בוצע'))

        # ---- vendors ----
        page.locator('.tab[data-tab=vendors]').click()
        check('vendor money', text(page, 'vendor-money'), 'ספקים סגורים ₪104,000 שולם ₪22,000 · נשאר ₪82,000')
        check('rejected vendor hidden', page.locator('[data-testid="vendor-צלם שנפסל"]').count(), 0)
        tid(page, 'vendor-אולם הגפן').click()
        check('call button is a real tel: link', page.eval_on_selector('[data-testid=vendor-call]', 'e => e.tagName + " " + e.getAttribute("href")'), 'A tel:0501234567')
        page.screenshot(path=f'{SHOTS}/06-vendor.png')
        page.go_back()
        expect(page.locator('#sub')).to_be_hidden(timeout=3000)
        check('browser back closes the sub-view', page.evaluate('location.hash'), '#vendors')

        # ---- settings: theme + confirm card ----
        page.locator('.tab[data-tab=settings]').click()
        page.locator('[data-action=theme][data-theme=dark]').click()
        check('dark theme', page.evaluate('document.documentElement.dataset.theme'), 'dark')
        check('theme saved', page.evaluate("localStorage.getItem('wedding:theme')"), 'dark')
        page.screenshot(path=f'{SHOTS}/07-settings-dark.png')
        page.locator('.tab[data-tab=overview]').click()
        page.screenshot(path=f'{SHOTS}/08-overview-dark.png')
        page.locator('.tab[data-tab=settings]').click()
        page.locator('[data-action=theme][data-theme=device]').click()
        check('install help for iPhone in Safari', page.locator('[data-testid=install-help]').count() + page.locator('[data-testid=notif]').count() >= 1, True)

        # ---- small screen 390×700 ----
        page.set_viewport_size({'width': 390, 'height': 700})
        tid(page, 'logout').click()
        page.wait_for_timeout(400)
        sh = rect(page, '.sheet')
        check('[390×700] confirm card fully on screen', sh['top'] >= 0 and sh['bottom'] <= 700, True)
        check('[390×700] confirm card above the tab bar (in the top layer)', page.evaluate("document.getElementById('layer').compareDocumentPosition(document.querySelector('.tabbar')) & Node.DOCUMENT_POSITION_PRECEDING ? true : false"), True)
        page.screenshot(path=f'{SHOTS}/09-confirm-390x700.png')
        page.locator('.scrim').click(position={'x': 30, 'y': 30})
        page.wait_for_timeout(350)
        check('tap on the dim background closes', page.locator('.sheet').count(), 0)
        page.locator('.tab[data-tab=overview]').click()
        page.screenshot(path=f'{SHOTS}/10-overview-390x700.png')
        layout_checks(page, 390, 700, '390×700 overview')
        page.locator('.tab[data-tab=tasks]').click()
        layout_checks(page, 390, 700, '390×700 tasks')
        page.set_viewport_size({'width': 393, 'height': 852})
        page.locator('.tab[data-tab=overview]').click()

        # ---- airplane mode ----
        page.wait_for_function('navigator.serviceWorker.controller !== null', timeout=10000)
        ctx.set_offline(True)
        page.close()
        page = open_page(ctx, url)
        expect(tid(page, 'countdown')).to_be_visible(timeout=10000)
        check('opens offline from the service worker', text(page, 'progress-text'), '4 מתוך 23 משימות')
        check('"no connection" bar', page.locator('#offline').is_visible(), True)
        page.locator('.tab[data-tab=tasks]').click()
        page.screenshot(path=f'{SHOTS}/11a-offline-tasks.png')
        target = API['tasks'][9]
        posts_before = len(API['posts'])
        page.locator(f'[data-testid="task-{target["id"]}"] .check-btn').click()
        page.wait_for_timeout(300)
        check('change shows at once offline (leaves the open list)', page.locator(f'[data-testid="task-{target["id"]}"]').count(), 0)
        check('change saved on the phone with id + time', sorted(page.evaluate("JSON.parse(localStorage.getItem('wedding:queue'))")[0].keys()), ['at', 'id', 'status', 'taskId'])
        check('sync line: waiting to send', text(page, 'sync'), 'שינוי אחד ממתין · יישלחו כשיחזור החיבור')
        check('nothing sent while offline', len(API['posts']), posts_before)
        page.screenshot(path=f'{SHOTS}/11-offline.png')
        ctx.set_offline(False)
        page.evaluate("window.dispatchEvent(new Event('online'))")
        expect(page.locator('#offline')).to_be_hidden()
        page.wait_for_function('document.getElementById("sync").textContent.startsWith("מעודכן")', timeout=8000)
        check('queued change sent when back online', API['posts'][-1], (target['id'], 'בוצע'))
        check('queue empty', page.evaluate("JSON.parse(localStorage.getItem('wedding:queue'))"), [])

        # ---- a new version arrives without reinstalling ----
        old_build = page.evaluate('window.BUILD_ID')
        new_build = 'test-' + old_build
        idx = os.path.join(site, 'index.html')
        with open(idx, encoding='utf8') as f:
            html = f.read()
        with open(idx, 'w', encoding='utf8') as f:
            f.write(html.replace(f'window.BUILD_ID = "{old_build}"', f'window.BUILD_ID = "{new_build}"'))
        with open(os.path.join(site, 'version.json'), 'w') as f:
            json.dump({'build': new_build}, f)
        page.locator(f'[data-testid="task-{API["tasks"][10]["id"]}"] .row-body').click()
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        expect(page.locator('#update')).to_be_visible(timeout=5000)
        check('busy → "new version · refresh" button', page.locator('#update').inner_text(), 'גרסה חדשה · רענון')
        page.screenshot(path=f'{SHOTS}/12-update-button.png')
        with page.expect_navigation(timeout=10000):
            tid(page, 'sub-back').click()
        page.wait_for_function('window.BUILD_ID !== undefined', timeout=10000)
        expect(page.locator('#title')).not_to_be_empty()
        check('reloaded into the new version', page.evaluate('window.BUILD_ID'), new_build)
        check('reload lands on the tab', page.evaluate('location.hash'), '#tasks')

        # ---- server not configured yet ----
        API['setup'] = False
        sctx = new_ctx(url)
        sp = sctx.new_page()
        sp.clock.set_fixed_time(NOW)
        sp.add_init_script(f"localStorage.setItem('wedding:code', {json.dumps(CODE)})")
        sp.goto(url)
        expect(tid(sp, 'setup-gate')).to_be_visible(timeout=10000)
        check('setup screen names what is missing', 'NOTION_TOKEN' in sp.inner_text('[data-testid=setup-gate]'), True)
        sctx.close()
        API['setup'] = True

        browser.close()

    check('no requests left the site', external, [])
    passed = sum(results)
    print(f'\n{passed}/{len(results)} checks passed')
    sys.exit(0 if passed == len(results) else 1)


if __name__ == '__main__':
    main()
