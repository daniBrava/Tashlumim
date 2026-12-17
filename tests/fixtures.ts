// Notion API-shaped pages (as returned by POST /v1/data_sources/:id/query), made up for tests.
let seq = 0;
const id = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
const rt = (s: string) => [{ type: 'text', plain_text: s, text: { content: s } }];

export function taskPage(o: { title: string; status?: string; category?: string; deadline?: string; priority?: string; owner?: string; notes?: string; id?: string }) {
  const pid = o.id ?? id();
  return {
    object: 'page', id: pid, url: `https://www.notion.so/${pid.replace(/-/g, '')}`, in_trash: false, archived: false,
    properties: {
      'משימה': { type: 'title', title: rt(o.title) },
      'סטטוס': { type: 'status', status: o.status ? { name: o.status } : null },
      'קטגוריה': { type: 'select', select: o.category ? { name: o.category } : null },
      'דדליין': { type: 'date', date: o.deadline ? { start: o.deadline, end: null } : null },
      'עדיפות': { type: 'select', select: o.priority ? { name: o.priority } : null },
      'אחראי': { type: 'select', select: o.owner ? { name: o.owner } : null },
      'הערות': { type: 'rich_text', rich_text: o.notes ? rt(o.notes) : [] },
      'דחיפות': { type: 'formula', formula: { type: 'string', string: '🔴' } },
    },
  };
}

export function vendorPage(o: { name: string; type?: string; contract?: string; phone?: string; total?: number; paid?: number; nextPayment?: string }) {
  const pid = id();
  return {
    object: 'page', id: pid, url: `https://www.notion.so/${pid.replace(/-/g, '')}`,
    properties: {
      'שם': { type: 'title', title: rt(o.name) },
      'סוג': { type: 'select', select: o.type ? { name: o.type } : null },
      'סטטוס חוזה': { type: 'status', status: o.contract ? { name: o.contract } : null },
      'טלפון': { type: 'phone_number', phone_number: o.phone ?? null },
      'מייל': { type: 'email', email: null },
      'איש קשר': { type: 'rich_text', rich_text: [] },
      'מחיר כולל': { type: 'number', number: o.total ?? null },
      'שולם עד כה': { type: 'number', number: o.paid ?? null },
      'מקדמה': { type: 'number', number: null },
      'מועד תשלום הבא': { type: 'date', date: o.nextPayment ? { start: o.nextPayment } : null },
      'הערות': { type: 'rich_text', rich_text: [] },
    },
  };
}
