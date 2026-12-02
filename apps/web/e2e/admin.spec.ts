import { expect, test, type Page } from '@playwright/test';

const noMatch = 'roomly-e2e-no-match-7f948a';

async function openRoute(page: Page, name: string, path: string) {
  await page.getByRole('navigation').getByRole('button', { name, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${path}(?:\\?.*)?$`));
}

test.describe('signed-in admin', () => {
  let token: string;

  test.beforeAll(async ({ browser, baseURL }) => {
    const loginId = process.env.ROOMLY_E2E_LOGIN_ID;
    const password = process.env.ROOMLY_E2E_PASSWORD;
    if (!loginId || !password) {
      throw new Error('Set ROOMLY_E2E_LOGIN_ID and ROOMLY_E2E_PASSWORD for the admin suite.');
    }

    const page = await browser.newPage({ baseURL });
    try {
      await page.goto('/');
      await page.getByRole('button', { name: 'Switch to dark mode' }).click();
      await page.getByLabel('Login ID').fill(loginId);
      await page.getByLabel('Password', { exact: true }).fill(password);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page.getByRole('navigation').getByRole('button', { name: 'Admin & Settings' })).toBeVisible();
      await expect(page.locator('html')).toHaveClass(/\bdark\b/);
      await page.reload();
      await expect(page.getByRole('navigation').getByRole('button', { name: 'Admin & Settings' })).toBeVisible();
      await expect(page.locator('html')).toHaveClass(/\bdark\b/);
      token = await page.evaluate(() => sessionStorage.getItem('smartbook_token') ?? '');
      expect(Boolean(token)).toBe(true);
    } finally {
      await page.close();
    }
  });

  test.beforeEach(async ({ page, baseURL }) => {
    await page.addInitScript(({ token, origin }) => {
      if (location.origin !== origin || sessionStorage.getItem('roomly-e2e-initialized')) return;
      sessionStorage.setItem('roomly-e2e-initialized', 'true');
      sessionStorage.setItem('smartbook_token', token);
    }, { token, origin: new URL(baseURL!).origin });

    await page.goto('/');
    await expect(page.getByRole('navigation').getByRole('button', { name: 'Dashboard' })).toBeVisible();
  });

  test('dashboard suggests a future booking after closing and validates the form', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-02T20:00:00+05:30'));
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Book a Room' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Dec 3, 2026', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Virtual meeting', exact: true }).click();
    const booking = page.getByRole('heading', { name: 'New Booking', exact: true });
    await expect(booking).toBeVisible();
    await page.getByRole('button', { name: 'Confirm Booking', exact: true }).click();
    const title = page.getByPlaceholder('e.g. Q3 Marketing Strategy');
    await expect(title).toBeFocused();
    expect(await title.evaluate((input: HTMLInputElement) => input.validity.valueMissing)).toBe(true);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(booking).toBeHidden();
  });

  test('standalone calendar switches between week and day and expands hours', async ({ page }) => {
    await openRoute(page, 'Calendar', '/calendar');
    const main = page.getByRole('main');
    await main.getByRole('button', { name: 'Week', exact: true }).click();
    await main.getByRole('button', { name: 'Next week', exact: true }).click();
    await main.getByRole('button', { name: 'Previous week', exact: true }).click();
    await main.getByRole('button', { name: 'Day', exact: true }).click();
    await main.getByRole('button', { name: '24 hours', exact: true }).click();
    await expect(main.getByRole('button', { name: 'Core hours', exact: true })).toBeVisible();
    await main.getByRole('button', { name: 'Today', exact: true }).click();
    await main.getByPlaceholder('Search rooms...').fill(noMatch);
    await expect(main.getByRole('heading', { level: 3 }).filter({ hasNotText: /Virtual meetings/ })).toHaveCount(0);
  });

  test('booking keeps the draft after a rejected save and confirms a retry', async ({ page }) => {
    // Supply only the records and writes this workflow needs. Authentication still uses the local API.
    await page.route('**/api/companies', route => route.fulfill({ json: [
      { id: 'e2e-company', name: 'E2E Company', code: 'E2E', active: true },
    ] }));
    await page.route('**/api/departments', route => route.fulfill({ json: [
      { id: 'e2e-dept', name: 'E2E Department', companyIds: ['e2e-company'], active: true },
    ] }));
    let attempts = 0;
    const bookingId = 'e2e-virtual-booking';
    await page.route('**/api/bookings', async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      const payload = route.request().postDataJSON();
      expect(payload).toMatchObject({ title: 'E2E virtual meeting', roomId: null, meetingMode: 'VIRTUAL' });
      attempts++;
      if (attempts === 1) {
        return route.fulfill({ status: 409, json: { error: 'Booking could not be saved. Try again.' } });
      }
      const savedBooking = { ...payload, id: bookingId, status: 'CONFIRMED' };
      await page.route(`**/api/bookings/${bookingId}`, get => get.fulfill({ json: savedBooking }));
      await route.fulfill({ status: 201, json: savedBooking });
    });

    await page.clock.setFixedTime(new Date('2026-12-02T10:00:00+05:30'));
    await page.reload();
    await page.getByRole('button', { name: 'Virtual meeting', exact: true }).click();
    const title = page.getByPlaceholder('e.g. Q3 Marketing Strategy');
    await title.fill('E2E virtual meeting');
    await page.getByRole('button', { name: 'Select company', exact: true }).click();
    await page.getByRole('button', { name: 'E2E Company', exact: true }).click();
    await page.getByRole('button', { name: 'Select department', exact: true }).click();
    await page.getByRole('button', { name: 'E2E Department', exact: true }).click();
    await page.getByPlaceholder('Name of the person leading').fill('E2E Organizer');
    const confirm = page.getByRole('button', { name: 'Confirm Booking', exact: true });
    await confirm.click();
    await expect(page.getByText('Booking could not be saved. Try again.', { exact: true })).toBeVisible();
    await expect(title).toHaveValue('E2E virtual meeting');
    await confirm.click();
    await expect(page.getByRole('heading', { name: 'New Booking' })).toBeHidden();
    await expect(page.getByText('Booking "E2E virtual meeting" confirmed successfully!')).toBeVisible();
    expect(attempts).toBe(2);
  });

  for (const route of [
    { nav: 'My Bookings', path: '/my-bookings', title: 'My Bookings', search: 'Search bookings...', empty: 'No matching bookings' },
    { nav: 'All Bookings', path: '/all-bookings', title: 'All Bookings', search: 'Search by title, user, company, room...', empty: 'No bookings found' },
    { nav: 'IT Queue', path: '/it-tasks', title: 'IT Support Queue', search: 'Search by title, host, company or room...', empty: 'No tasks match your search.' },
    { nav: 'Admin Services', path: '/admin-services', title: 'Administration Services', search: 'Search by title, host, company, room or item...', empty: 'No requests match your search.' },
  ]) {
    test(`${route.nav} filters results`, async ({ page }) => {
      await openRoute(page, route.nav, route.path);
      const main = page.getByRole('main');
      await expect(main.getByRole('heading', { name: route.title, exact: true })).toBeVisible();
      const search = main.getByPlaceholder(route.search);
      await search.fill(noMatch);
      await expect(main.getByText(route.empty, { exact: true })).toBeVisible();
      await search.clear();
      await expect(search).toHaveValue('');
    });
  }

  test('room requests switches between pending and rejected views', async ({ page }) => {
    await openRoute(page, 'Room Requests', '/room-requests');
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { name: 'Room Requests' })).toBeVisible();
    await main.getByRole('button', { name: 'Rejected' }).click();
    await expect(main.getByRole('button', { name: 'Rejected' })).toHaveClass(/shadow-sm/);
    await main.getByRole('button', { name: /^Pending/ }).click();
    await expect(main.getByRole('button', { name: /^Pending/ })).toHaveClass(/shadow-sm/);
  });

  test('reports changes the date range and downloads exports', async ({ page }) => {
    await openRoute(page, 'Reports', '/reports');
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { name: 'Reports & Analytics' })).toBeVisible();
    await main.getByRole('button', { name: '7 days', exact: true }).click();
    const days = await main.locator('input[type="date"]').evaluateAll(inputs => {
      const [start, end] = inputs as HTMLInputElement[];
      return (Date.parse(end.value) - Date.parse(start.value)) / 86_400_000;
    });
    expect(days).toBe(6);
    for (const [item, ext] of [['Summary report', /\.pdf$/], ['Full workbook (.xlsx)', /\.xlsx$/], ['Booking records', /\.csv$/]] as const) {
      await main.getByRole('button', { name: /^Export/ }).click();
      const group = item === 'Booking records' ? main.getByRole('menuitem', { name: /^Booking records/ }).last() : main.getByRole('menuitem', { name: new RegExp(`^${item.replace(/[()]/g, '\\$&')}`) });
      const [download] = await Promise.all([page.waitForEvent('download'), group.click()]);
      expect(download.suggestedFilename()).toMatch(ext);
    }
  });

  test('admin workspace opens each section and the room form', async ({ page }) => {
    await openRoute(page, 'Admin & Settings', '/admin');
    const main = page.getByRole('main');
    await main.getByRole('button', { name: 'Add Room', exact: true }).click();
    await expect(main.getByRole('heading', { name: 'New Room' })).toBeVisible();
    for (const [button, heading] of [
      ['Blocks', 'Block Management'], ['Facilities', 'Facility Management'],
      ['Users', 'User Management'], ['Company & Dept', 'Companies'],
      ['General Portal', 'Settings'], ['LDAP / SSO (soon)', 'LDAP / Active Directory sign-in'],
      ['SMTP / Email', 'SMTP / Email'], ['Database', 'Database'],
      ['Reports', 'Reports & Analytics'], ['Audit Log', 'Audit Log'],
    ]) {
      await main.getByRole('button', { name: button, exact: true }).click();
      await expect(main.getByRole('heading', { name: heading, exact: true }).first()).toBeVisible();
    }
    await main.getByPlaceholder('Search by user, action, details, or IP...').fill(noMatch);
    await expect(main.getByText('No entries match your search.')).toBeVisible();
    const download = page.waitForEvent('download');
    await main.getByRole('button', { name: 'Export CSV', exact: true }).click();
    expect((await download).suggestedFilename()).toMatch(/^audit-log-\d{4}-\d{2}-\d{2}\.csv$/);
  });

  test('logout clears the session and gates a direct admin visit', async ({ page }) => {
    await page.locator('[aria-haspopup="menu"]').click();
    await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
    await page.goto('/admin');
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Admin Workspace' })).toHaveCount(0);
  });

  test('mobile navigation can open, close, and navigate', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const open = page.getByRole('button', { name: 'Open navigation' });
    const close = page.getByRole('button', { name: 'Close navigation' });
    await open.click();
    await expect(close).toBeInViewport();
    await close.click();
    await expect(close).not.toBeInViewport();
    await open.click();
    await openRoute(page, 'My Bookings', '/my-bookings');
    await expect(page.getByRole('heading', { name: 'My Bookings', exact: true })).toBeVisible();
    await expect(close).not.toBeInViewport();
  });

  test('mobile routes scroll vertically without horizontal page overflow in night mode', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Switch to dark mode' }).click();
    for (const path of ['/', '/calendar', '/my-bookings', '/all-bookings', '/room-requests', '/it-tasks', '/admin-services', '/reports', '/admin']) {
      await page.goto(path);
      const main = page.getByRole('main');
      await expect(main).toBeVisible();
      await expect(page.locator('html')).toHaveClass(/\bdark\b/);
      const dimensions = await main.evaluate(element => {
        element.scrollTop = element.scrollHeight;
        return {
          overflow: element.scrollWidth - element.clientWidth,
          scroll: Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop),
        };
      });
      expect(dimensions.overflow, path).toBeLessThanOrEqual(1);
      expect(dimensions.scroll, path).toBeLessThanOrEqual(1);
    }
  });

  test('desktop routes keep a stable scrollbar gutter across both themes', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 720 });
    const main = page.getByRole('main');
    const gutter = () => main.evaluate(element => Math.round(element.getBoundingClientRect().width) - element.clientWidth);
    await expect(main).toHaveCSS('scrollbar-gutter', 'stable');
    const expectedGutter = await gutter();

    for (const path of ['/', '/calendar', '/my-bookings', '/all-bookings', '/room-requests', '/it-tasks', '/admin-services', '/reports', '/admin']) {
      await page.goto(path);
      await expect(main).toBeVisible();
      for (const theme of ['night', 'day']) {
        const targetTheme = theme === 'night' ? 'dark' : 'light';
        const toggle = page.getByRole('button', { name: `Switch to ${targetTheme} mode` });
        if (await toggle.isVisible()) await toggle.click();
        await expect(page.locator('html')).toHaveCSS('color-scheme', theme === 'night' ? 'dark' : 'normal');
        expect(await gutter(), `${path} in ${theme} mode`).toBe(expectedGutter);
        const dimensions = await main.evaluate(element => {
          element.scrollTop = element.scrollHeight;
          return {
            overflow: element.scrollWidth - element.clientWidth,
            remainder: element.scrollHeight - element.clientHeight - element.scrollTop,
          };
        });
        expect(dimensions.overflow, `${path} in ${theme} mode`).toBeLessThanOrEqual(1);
        expect(Math.abs(dimensions.remainder), `${path} in ${theme} mode`).toBeLessThanOrEqual(1);
      }
    }
  });

  test('a wheel gesture over the Day and Week grids scrolls the page', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.route('**/api/rooms', route => route.fulfill({ json: Array.from({ length: 12 }, (_, index) => ({
      id: `scroll-room-${index + 1}`, name: `Room ${index + 1}`, type: 'Conference', block: 'Main', capacity: 8, facilities: [],
    })) }));
    await page.goto('/calendar');
    const main = page.getByRole('main');
    for (const view of ['Day', 'Week']) {
      await main.getByRole('button', { name: view, exact: true }).click();
      const grid = main.getByRole('region', { name: view === 'Day' ? /^Room schedule for/ : 'Weekly room schedule' });
      await expect(grid).toBeInViewport();
      expect(await grid.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
      const box = await grid.boundingBox();
      expect(box).not.toBeNull();
      await page.mouse.move(box!.x + 80, box!.y + 100);
      await page.mouse.wheel(250, 0);
      await expect.poll(() => grid.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
      expect(await main.evaluate(element => element.scrollLeft)).toBe(0);
      await page.mouse.wheel(0, 250);
      await expect.poll(() => main.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
      await main.evaluate(element => { element.scrollTop = 0; });
    }
  });

  test('calendar shows seven days in Week view at phone and desktop widths', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-02T10:00:00+05:30'));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/calendar');
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { name: 'Wednesday, December 2' })).toBeVisible();
    await main.getByRole('button', { name: 'Week', exact: true }).click();
    await expect(main.getByRole('heading', { level: 3 })).toHaveCount(7);
    await expect(main.getByRole('heading', { name: 'Sunday, December 6' })).toBeVisible();
    await main.getByRole('button', { name: 'Next week', exact: true }).click();
    await expect(main.getByRole('heading', { name: 'Sunday, December 13' })).toBeVisible();
    await main.getByRole('button', { name: 'Today', exact: true }).click();
    await page.setViewportSize({ width: 1440, height: 900 });
    const week = main.getByRole('region', { name: 'Weekly room schedule' });
    const dayColumns = week.getByRole('group', { name: /^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), / });
    await expect(dayColumns).toHaveCount(7);
    const columnPositions = await dayColumns.evaluateAll(elements =>
      elements.map(element => ({ x: element.getBoundingClientRect().x, y: element.getBoundingClientRect().y })));
    expect(new Set(columnPositions.map(column => column.y)).size).toBe(1);
    expect(new Set(columnPositions.map(column => column.x)).size).toBe(7);
    const navigator = main.getByRole('region', { name: 'Month navigator' });
    await navigator.getByRole('button', { name: 'Next month' }).click();
    await expect(navigator.getByRole('heading', { name: 'January 2027' })).toBeVisible();
    await navigator.getByRole('button', { name: 'Thursday, January 7, 2027', exact: true }).click();
    await expect(week.getByRole('group', { name: 'Thursday, January 7' })).toBeVisible();
    await week.getByRole('button', { name: 'Open Thursday, January 7 in Day view' }).click();
    await expect(main.getByRole('region', { name: 'Room schedule for Thursday, January 7' })).toBeVisible();
  });

  test('week calendar keeps bookings, blocks, and available slots in the correct room', async ({ page }) => {
    const rooms = ['Birch', 'Cedar'].map(name => ({ id: name, name, block: 'Main', facilities: [], capacity: 8, type: 'Conference' }));
    await page.route('**/api/rooms', route => route.fulfill({ json: rooms }));
    await page.route('**/api/bookings', route => route.fulfill({ json: rooms.map(room => ({
      id: room.id, roomId: room.id, title: `${room.name} standup`, status: 'CONFIRMED', meetingMode: 'IN_PERSON',
      userId: 'calendar-fixture-user', userName: 'Calendar Fixture', startTime: '2026-12-02T11:00:00+05:30',
      endTime: '2026-12-02T12:00:00+05:30', itRequirements: { status: 'COMPLETED' }, serviceRequests: [],
    })) }));
    await page.route('**/api/blocked-slots', route => route.fulfill({ json: [{
      id: 'birch-block', roomId: 'Birch', reason: 'Projector repair',
      startTime: '2026-12-02T13:00:00+05:30', endTime: '2026-12-02T14:00:00+05:30',
    }] }));
    await page.clock.setFixedTime(new Date('2026-12-02T10:00:00+05:30'));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/calendar');
    await page.getByRole('button', { name: 'Switch to dark mode' }).click();
    await page.getByRole('button', { name: 'Week', exact: true }).click();
    const wednesday = page.getByRole('group', { name: 'Wednesday, December 2' });
    const birchRoom = wednesday.getByRole('group', { name: 'Birch', exact: true });
    const cedarRoom = wednesday.getByRole('group', { name: 'Cedar', exact: true });
    const birch = birchRoom.getByRole('button', { name: /Birch standup/ });
    const cedar = cedarRoom.getByRole('button', { name: /Cedar standup/ });
    await expect(birch).toBeVisible();
    await expect(cedar).toBeVisible();
    const [left, right] = await Promise.all([birch.boundingBox(), cedar.boundingBox()]);
    expect(left?.y).toBe(right?.y);
    expect(left?.x).not.toBe(right?.x);
    await expect(page.getByRole('group', { name: 'Thursday, December 3' }).getByRole('group', { name: 'Birch' })).toBeVisible();
    await expect(birchRoom.getByText('Projector repair', { exact: true })).toBeVisible();
    await expect(birchRoom.getByRole('button', { name: 'Book Birch on Wednesday, December 2 at 1:00 PM' })).toHaveCount(0);
    await cedarRoom.getByRole('button', { name: 'Book Cedar on Wednesday, December 2 at 1:00 PM' }).click();
    await expect(page.getByRole('heading', { name: 'New Booking' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Cedar', exact: true })).toBeVisible();
    await expect(page.getByText(/1:00 PM – 2:00 PM/)).toBeVisible();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByLabel('Filter by room').selectOption('Birch');
    await expect(cedarRoom).toHaveCount(0);
    await expect(birch).toBeVisible();
  });

  test('day and week expose direct half-hour booking targets', async ({ page }) => {
    await page.route('**/api/rooms', route => route.fulfill({ json: [
      { id: 'birch', name: 'Birch', block: 'Main', facilities: [], capacity: 8, type: 'Conference' },
    ] }));
    await page.route('**/api/bookings', route => route.fulfill({ json: [] }));
    await page.route('**/api/blocked-slots', route => route.fulfill({ json: [] }));
    await page.clock.setFixedTime(new Date('2026-12-02T10:00:00+05:30'));
    await page.reload();
    await openRoute(page, 'Calendar', '/calendar');
    const main = page.getByRole('main');
    const target = 'Book Birch, Wednesday, December 2 at 10:30 AM';
    await main.getByRole('button', { name: target }).click();
    await expect(page.getByRole('heading', { name: 'New Booking', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await main.getByRole('button', { name: 'Week', exact: true }).click();
    await main.getByRole('button', { name: 'Book Birch on Wednesday, December 2 at 10:30 AM' }).click();
    await expect(page.getByRole('heading', { name: 'New Booking', exact: true })).toBeVisible();
    await expect(page.getByText(/10:30 AM – 11:30 AM/)).toBeVisible();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  });

  test('day and week keep the date and room context pinned while the page scrolls', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.route('**/api/rooms', route => route.fulfill({ json: [
      { id: 'birch', name: 'Birch', block: 'Main', facilities: [], capacity: 8, type: 'Conference' },
      { id: 'cedar', name: 'Cedar', block: 'Main', facilities: [], capacity: 8, type: 'Conference' },
    ] }));
    await page.route('**/api/bookings', route => route.fulfill({ json: [] }));
    await page.clock.setFixedTime(new Date('2026-12-02T10:00:00+05:30'));
    await page.reload();
    await openRoute(page, 'Calendar', '/calendar');
    const main = page.getByRole('main');
    for (const view of ['Day', 'Week']) {
      await main.getByRole('button', { name: view, exact: true }).click();
      const pinned = main.locator('[aria-label^="Pinned schedule for"]').first();
      await expect(pinned).toBeVisible();
      await expect(pinned.getByText('Birch', { exact: true })).toBeVisible();
      await main.evaluate(element => { element.scrollTop = 450; });
      await expect.poll(async () => {
        const [bar, viewport] = await Promise.all([pinned.boundingBox(), main.boundingBox()]);
        return Math.round((bar?.y ?? 0) - (viewport?.y ?? 0));
      }).toBe(0);
      await main.evaluate(element => { element.scrollTop = 0; });
    }
  });

  test('Jump to now reveals and scrolls to a time outside core hours', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-02T20:00:00+05:30'));
    await page.reload();
    await openRoute(page, 'Calendar', '/calendar');
    const main = page.getByRole('main');
    await main.getByRole('button', { name: 'Jump to now' }).click();
    await expect(main.getByRole('button', { name: 'Core hours', exact: true })).toBeVisible();
    await expect(main.locator('[data-calendar-current-time]')).toBeVisible();
    await expect.poll(() => main.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  });

  test('room finder accounts for duration and capacity and opens the matching slot', async ({ page }) => {
    const rooms = [
      { id: 'small', name: 'Small Room', block: 'Main', facilities: [], capacity: 4, type: 'Conference' },
      { id: 'medium', name: 'Medium Room', block: 'Main', facilities: [], capacity: 8, type: 'Conference' },
      { id: 'large', name: 'Large Room', block: 'Main', facilities: [], capacity: 10, type: 'Conference' },
    ];
    await page.route('**/api/rooms', route => route.fulfill({ json: rooms }));
    await page.route('**/api/bookings', route => route.fulfill({ json: [{
      id: 'small-booking', roomId: 'small', title: 'Busy', status: 'CONFIRMED', meetingMode: 'IN_PERSON', userId: 'other', userName: 'Other',
      startTime: '2026-12-02T11:00:00+05:30', endTime: '2026-12-02T12:00:00+05:30', participants: 2, itRequirements: { status: 'COMPLETED' }, serviceRequests: [],
    }, {
      id: 'medium-booking', roomId: 'medium', title: 'Busy', status: 'CONFIRMED', meetingMode: 'IN_PERSON', userId: 'other', userName: 'Other',
      startTime: '2026-12-02T11:00:00+05:30', endTime: '2026-12-02T12:00:00+05:30', participants: 2, itRequirements: { status: 'COMPLETED' }, serviceRequests: [],
    }] }));
    await page.route('**/api/blocked-slots', route => route.fulfill({ json: [] }));
    await page.clock.setFixedTime(new Date('2026-12-02T10:00:00+05:30'));
    await page.reload();
    await openRoute(page, 'Calendar', '/calendar');
    const main = page.getByRole('main');
    await main.getByRole('button', { name: 'Find a room', exact: true }).click();
    await main.getByLabel('Finder start time').fill('2026-12-02T10:30');
    await main.getByLabel('Finder duration').selectOption('1.5');
    await main.getByLabel('Finder capacity').fill('6');
    await main.getByRole('button', { name: 'Search availability' }).click();
    const results = main.getByRole('region', { name: 'Find an available room' });
    await expect(results.getByRole('button', { name: /Large Room.*Up to 10/ })).toBeVisible();
    await expect(results.getByRole('button', { name: /Small Room/ })).toHaveCount(0);
    await expect(results.getByRole('button', { name: /Medium Room/ })).toHaveCount(0);
    await results.getByRole('button', { name: /Large Room.*Up to 10/ }).click();
    await expect(page.getByRole('heading', { name: 'New Booking', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Large Room', exact: true })).toBeVisible();
    await expect(page.getByLabel('Start minute')).toHaveValue('30');
    await expect(page.getByLabel('Duration (hrs)')).toHaveValue('1.5');
  });

  test('calendar date, mode, and room filter are restored from the URL', async ({ page }) => {
    await page.route('**/api/rooms', route => route.fulfill({ json: [
      { id: 'birch', name: 'Birch', block: 'Main', facilities: [], capacity: 8, type: 'Conference' },
      { id: 'cedar', name: 'Cedar', block: 'Main', facilities: [], capacity: 8, type: 'Conference' },
    ] }));
    await page.clock.setFixedTime(new Date('2026-12-02T10:00:00+05:30'));
    await page.goto('/calendar?date=2026-12-09&view=week&room=cedar');
    const main = page.getByRole('main');
    await expect(main.getByRole('button', { name: 'Week', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(main.getByLabel('Filter by room')).toHaveValue('cedar');
    await expect(main.getByText('Dec 7 – Dec 13', { exact: true }).first()).toBeVisible();
    await expect(page).toHaveURL(/date=2026-12-09.*view=week.*room=cedar/);
    await page.reload();
    await expect(main.getByRole('button', { name: 'Week', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(main.getByLabel('Filter by room')).toHaveValue('cedar');
  });

  test('employee room request is approved by a separate lead session and appears confirmed to requester', async ({ browser, baseURL }) => {
    const contextFor = async (actor: { id: string; name: string; role: string; domainId: string; email: string; companyId: string; departmentId: string; designationId: string }) => {
      const context = await browser.newContext({ baseURL });
      const page = await context.newPage();
      await page.addInitScript(savedToken => sessionStorage.setItem('smartbook_token', savedToken), token);
      await page.route('**/api/auth/me', route => route.fulfill({ json: { ...actor, token } }));
      await page.route('**/api/rooms', route => route.fulfill({ json: [
        { id: 'approval-room', name: 'Approval Room', block: 'Main', facilities: [], capacity: 8, type: 'Conference' },
      ] }));
      await page.route('**/api/companies', route => route.fulfill({ json: [{ id: 'approval-company', name: 'Approval Co', code: 'AC', active: true }] }));
      await page.route('**/api/departments', route => route.fulfill({ json: [{ id: 'approval-dept', name: 'Product', companyIds: ['approval-company'], active: true }] }));
      return { context, page };
    };
    const request = {
      id: 'cross-session-room-request', roomId: 'approval-room', title: 'Cross-session approval check', status: 'REQUESTED', meetingMode: 'IN_PERSON',
      userId: 'e2e-employee', userName: 'E2E Employee', company: 'Approval Co', department: 'Product', chairPerson: 'E2E Chair', participants: 2,
      startTime: '2026-12-02T10:00:00+05:30', endTime: '2026-12-02T11:00:00+05:30', attendeeIds: [], agenda: '',
      itRequirements: { status: 'COMPLETED' }, serviceRequests: [],
    };
    let sharedRequest: typeof request | null = null;
    const setupBookingFlow = async (page: Page) => {
      await page.route('**/api/bookings**', async route => {
        const method = route.request().method();
        if (method === 'POST' && new URL(route.request().url()).pathname === '/api/bookings') {
          const payload = route.request().postDataJSON();
          sharedRequest = { ...request, ...payload, id: request.id, status: 'REQUESTED' };
          return route.fulfill({ status: 201, json: sharedRequest });
        }
        if (method === 'PATCH' && route.request().url().endsWith(`/${request.id}/status`)) {
          sharedRequest = { ...request, ...sharedRequest, status: route.request().postDataJSON().status };
          return route.fulfill({ json: sharedRequest });
        }
        return route.fulfill({ json: sharedRequest ? [sharedRequest] : [] });
      });
      await page.route('**/api/blocked-slots', route => route.fulfill({ json: [] }));
    };
    const employee = await contextFor({ id: 'e2e-employee', name: 'E2E Employee', role: 'EMPLOYEE', domainId: 'e2e-employee', email: 'employee@example.com', companyId: 'approval-company', departmentId: 'approval-dept', designationId: 'approval-designation' });
    const lead = await contextFor({ id: 'e2e-lead', name: 'E2E Lead', role: 'TEAM_LEAD', domainId: 'e2e-lead', email: 'lead@example.com', companyId: 'approval-company', departmentId: 'approval-dept', designationId: 'approval-designation' });
    try {
      await setupBookingFlow(employee.page);
      await employee.page.clock.setFixedTime(new Date('2026-12-02T09:00:00+05:30'));
      await employee.page.goto('/calendar');
      employee.page.setDefaultTimeout(8_000);
      await employee.page.getByRole('button', { name: 'Book Approval Room, Wednesday, December 2 at 10:00 AM' }).click();
      await employee.page.getByPlaceholder('e.g. Q3 Marketing Strategy').fill('Cross-session approval check');
      await employee.page.getByPlaceholder('Name of the person leading').fill('E2E Chair');
      await employee.page.getByRole('button', { name: 'Send Room Request', exact: true }).click();
      await expect(employee.page.getByText('Room request sent for approval')).toBeVisible();
      expect(sharedRequest?.status).toBe('REQUESTED');

      await setupBookingFlow(lead.page);
      await lead.page.goto('/room-requests');
      await expect(lead.page.getByText('Cross-session approval check', { exact: true })).toBeVisible();
      await lead.page.getByRole('button', { name: 'Approve', exact: true }).click();
      await lead.page.getByRole('button', { name: 'Approve', exact: true }).last().click();
      await expect.poll(() => sharedRequest?.status).toBe('CONFIRMED');

      await employee.page.goto('/my-bookings');
      await expect(employee.page.getByText('Cross-session approval check', { exact: true })).toBeVisible();
      await expect(employee.page.getByText('CONFIRMED', { exact: true })).toBeVisible();
    } finally {
      await employee.context.close();
      await lead.context.close();
    }
  });

  test('session restore fetches the booking list once', async ({ page }) => {
    let bookingRequests = 0;
    page.on('request', request => {
      if (request.method() === 'GET' && new URL(request.url()).pathname === '/api/bookings') bookingRequests++;
    });
    await page.goto('/my-bookings');
    await expect(page.getByRole('heading', { name: 'My Bookings', exact: true })).toBeVisible();
    expect(bookingRequests).toBe(1);
  });
});
