// Notion → app data. Pure functions, shared by the Worker (server) and the tests.
// The property names are the Hebrew ones used in the wedding workspace in Notion.

export type Group = 'todo' | 'doing' | 'done' | 'na';
export type Owner = 'חתן' | 'כלה' | 'שנינו' | string;
export type ContractStage = 'signed' | 'quote' | 'checking' | 'rejected';

export interface Task {
  id: string;
  title: string;
  status: string; // the Notion option name, e.g. "בוצע"
  category: string;
  deadline: string; // YYYY-MM-DD or ''
  priority: string; // גבוהה / בינונית / נמוכה / ''
  owner: Owner;
  notes: string;
  url: string;
}

export interface Vendor {
  id: string;
  name: string;
  type: string;
  contract: string; // Notion option name
  contact: string;
  phone: string;
  email: string;
  total: number | null;
  paid: number | null;
  deposit: number | null;
  nextPayment: string;
  notes: string;
  url: string;
}

export interface Data {
  fetchedAt: string;
  tasks: Task[];
  vendors: Vendor[];
}

export const TASK_PROPS = {
  title: 'משימה', status: 'סטטוס', category: 'קטגוריה', deadline: 'דדליין', priority: 'עדיפות', owner: 'אחראי', notes: 'הערות',
} as const;
export const VENDOR_PROPS = {
  name: 'שם', type: 'סוג', contract: 'סטטוס חוזה', contact: 'איש קשר', phone: 'טלפון', email: 'מייל',
  total: 'מחיר כולל', paid: 'שולם עד כה', deposit: 'מקדמה', nextPayment: 'מועד תשלום הבא', notes: 'הערות',
} as const;

/** Statuses the app may write back to Notion (the options of the "סטטוס" property). */
export const STATUSES = ['לא התחיל', 'בתהליך', 'ממתין למישהו', 'בוצע', 'לא רלוונטי'] as const;
export const DONE = 'בוצע';
export const OPEN = 'לא התחיל';

export function groupOf(status: string): Group {
  if (status === 'בוצע') return 'done';
  if (status === 'לא רלוונטי') return 'na';
  if (status === 'בתהליך' || status === 'ממתין למישהו') return 'doing';
  return 'todo';
}

export function stageOf(contract: string): ContractStage {
  if (contract === 'חוזה חתום') return 'signed';
  if (contract === 'נפסל') return 'rejected';
  if (contract === 'הצעת מחיר') return 'quote';
  return 'checking';
}

type Prop = Record<string, any> | undefined;

function plain(rich: any[] | undefined): string {
  return Array.isArray(rich) ? rich.map((r) => r?.plain_text ?? '').join('').trim() : '';
}

export function readProp(p: Prop): string {
  if (!p) return '';
  switch (p.type) {
    case 'title': return plain(p.title);
    case 'rich_text': return plain(p.rich_text);
    case 'status': return p.status?.name ?? '';
    case 'select': return p.select?.name ?? '';
    case 'date': return (p.date?.start ?? '').slice(0, 10);
    case 'phone_number': return p.phone_number ?? '';
    case 'email': return p.email ?? '';
    case 'url': return p.url ?? '';
    case 'number': return p.number == null ? '' : String(p.number);
    default: return '';
  }
}

function num(p: Prop): number | null {
  return p && p.type === 'number' && typeof p.number === 'number' ? p.number : null;
}

export function toTask(page: any): Task {
  const pr = page?.properties ?? {};
  return {
    id: String(page.id),
    title: readProp(pr[TASK_PROPS.title]) || 'ללא שם',
    status: readProp(pr[TASK_PROPS.status]) || OPEN,
    category: readProp(pr[TASK_PROPS.category]),
    deadline: readProp(pr[TASK_PROPS.deadline]),
    priority: readProp(pr[TASK_PROPS.priority]),
    owner: readProp(pr[TASK_PROPS.owner]),
    notes: readProp(pr[TASK_PROPS.notes]),
    url: String(page.url ?? ''),
  };
}

export function toVendor(page: any): Vendor {
  const pr = page?.properties ?? {};
  return {
    id: String(page.id),
    name: readProp(pr[VENDOR_PROPS.name]) || 'ללא שם',
    type: readProp(pr[VENDOR_PROPS.type]),
    contract: readProp(pr[VENDOR_PROPS.contract]) || 'בבדיקה',
    contact: readProp(pr[VENDOR_PROPS.contact]),
    phone: readProp(pr[VENDOR_PROPS.phone]),
    email: readProp(pr[VENDOR_PROPS.email]),
    total: num(pr[VENDOR_PROPS.total]),
    paid: num(pr[VENDOR_PROPS.paid]),
    deposit: num(pr[VENDOR_PROPS.deposit]),
    nextPayment: readProp(pr[VENDOR_PROPS.nextPayment]),
    notes: readProp(pr[VENDOR_PROPS.notes]),
    url: String(page.url ?? ''),
  };
}

/** Body for PATCH /v1/pages/:id that sets a task's status. */
export function statusPatch(status: string) {
  return { properties: { [TASK_PROPS.status]: { status: { name: status } } } };
}

export function isValidStatus(s: unknown): s is (typeof STATUSES)[number] {
  return typeof s === 'string' && (STATUSES as readonly string[]).includes(s);
}

/** Notion page ids: 32 hex chars, with or without dashes. */
export function isPageId(s: string): boolean {
  return /^[0-9a-f]{32}$/i.test(s.replace(/-/g, ''));
}
