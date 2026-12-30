// The administration hub (`/admin/settings`): its groups and cards, declared once.
// The hub, the console rail, the app bar's drill-down title and the settings
// route guard read this array, so a card's `permission` is the page's guard:
// the hub never shows a card whose page would deny the viewer.
// Imports only icons and types, so the shell navigation can import it without a cycle.
import ApiOutlinedIcon from '@mui/icons-material/ApiOutlined';
import BarChartOutlinedIcon from '@mui/icons-material/BarChartOutlined';
import DatasetOutlinedIcon from '@mui/icons-material/DatasetOutlined';
import DashboardCustomizeOutlinedIcon from '@mui/icons-material/DashboardCustomizeOutlined';
import ExtensionOutlinedIcon from '@mui/icons-material/ExtensionOutlined';
import FactCheckOutlinedIcon from '@mui/icons-material/FactCheckOutlined';
import GroupsOutlinedIcon from '@mui/icons-material/GroupsOutlined';
import HistoryOutlinedIcon from '@mui/icons-material/HistoryOutlined';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import LockPersonOutlinedIcon from '@mui/icons-material/LockPersonOutlined';
import MemoryOutlinedIcon from '@mui/icons-material/MemoryOutlined';
import MonitorHeartOutlinedIcon from '@mui/icons-material/MonitorHeartOutlined';
import PeopleOutlineIcon from '@mui/icons-material/PeopleOutline';
import PlaylistAddCheckOutlinedIcon from '@mui/icons-material/PlaylistAddCheckOutlined';
import PolicyOutlinedIcon from '@mui/icons-material/PolicyOutlined';
import PublicOutlinedIcon from '@mui/icons-material/PublicOutlined';
import SpeedOutlinedIcon from '@mui/icons-material/SpeedOutlined';
import TravelExploreOutlinedIcon from '@mui/icons-material/TravelExploreOutlined';
import TuneOutlinedIcon from '@mui/icons-material/TuneOutlined';
import ManageSearchOutlinedIcon from '@mui/icons-material/ManageSearchOutlined';
import QuestionAnswerOutlinedIcon from '@mui/icons-material/QuestionAnswerOutlined';
import SchemaOutlinedIcon from '@mui/icons-material/SchemaOutlined';
import type { SettingsSectionDef } from '../components/settings/registry';

export const ADMIN_HUB_PATH = '/admin/settings';
/** Tokens by person; a person's page is `/users/:userId` under it. */
export const AI_USAGE_PATH = '/admin/settings/ai-usage';
/** Home links here while there is no connection (#1007). */
export const SAMPLE_DATA_PATH = '/admin/settings/sample-data';
/** Who can reach what; its filters are in the address (`accessReviewLink`). */
export const ACCESS_REVIEW_PATH = '/admin/settings/access-review';
export const ADMIN_HUB_TITLE = 'Administration';
export const ADMIN_HUB_SUBTITLE = 'Users, access, AI providers and platform settings.';

export const ADMIN_SECTIONS: SettingsSectionDef[] = [
  {
    label: 'People & access',
    cards: [
      {
        title: 'Users',
        description: 'Add people, see how each one signs in, and help someone who is locked out.',
        Icon: PeopleOutlineIcon,
        path: '/admin/settings/users',
        // `users:read` is what GET /api/users enforces.
        permission: 'users:read',
        adminOnly: true,
      },
      {
        title: 'Groups',
        description: 'Teams you share ontologies, semantic models, connections and AI models with.',
        Icon: GroupsOutlinedIcon,
        path: '/admin/settings/groups',
        // `users:read` is what GET /api/groups enforces; changing a group needs `users:write`.
        permission: 'users:read',
      },
      {
        title: 'Access review',
        description: 'Everything that can be shared, its owner and who can reach it.',
        Icon: PolicyOutlinedIcon,
        path: ACCESS_REVIEW_PATH,
        // `rbac:manage` is what GET /api/access/review enforces.
        permission: 'rbac:manage',
      },
      {
        title: 'Allowlist',
        description: 'The email addresses allowed to sign in.',
        Icon: PlaylistAddCheckOutlinedIcon,
        path: '/admin/settings/allowlist',
        // `allowlist:read` is what GET /api/allowlist enforces.
        permission: 'allowlist:read',
      },
      {
        title: 'Authentication',
        description: 'Sign-in methods and password rules.',
        Icon: LockPersonOutlinedIcon,
        path: '/admin/settings/authentication',
        // GET /api/admin/auth-status and GET /api/system-settings need `system_settings:read`;
        // saving the password rules needs `system_settings:write`.
        permission: 'system_settings:read',
      },
    ],
  },
  {
    label: 'AI',
    cards: [
      {
        title: 'LLM providers',
        description: 'The AI providers, their models and who can use each model.',
        Icon: MemoryOutlinedIcon,
        path: '/admin/settings/llm-providers',
        // Every role can read the enabled providers (the chat's model picker),
        // so the admin page also needs the admin role, as its edits need `llm_providers:write`.
        permission: 'llm_providers:read',
        adminOnly: true,
      },
      {
        title: 'Agent configuration',
        description: 'Per-provider model parameters for the Data Agent and the Semantic Model Agent.',
        Icon: TuneOutlinedIcon,
        path: '/admin/settings/agents',
        permission: 'system_settings:read',
      },
      {
        title: 'Semantic models',
        description: 'How semantic models are generated.',
        Icon: SchemaOutlinedIcon,
        path: '/admin/settings/semantic-models',
        // GET /api/system-settings needs `system_settings:read`; saving needs `system_settings:write`.
        permission: 'system_settings:read',
      },
      {
        title: 'Ontology Doctor',
        description: 'When check-ups of the ontologies run, and their limits.',
        Icon: MonitorHeartOutlinedIcon,
        path: '/admin/settings/ontology-doctor',
        // GET /api/system-settings needs `system_settings:read`; saving needs `system_settings:write`.
        permission: 'system_settings:read',
      },
      {
        title: 'Value index',
        description: 'Let the Data Agent match filter terms to the values columns store.',
        Icon: ManageSearchOutlinedIcon,
        path: '/admin/settings/value-index',
        // GET /api/system-settings needs `system_settings:read`; saving needs `system_settings:write`.
        permission: 'system_settings:read',
      },
      {
        title: 'Deep research',
        description: 'Set the limits of a researched report with evidence.',
        Icon: TravelExploreOutlinedIcon,
        path: '/admin/settings/deep-research',
        // GET /api/system-settings needs `system_settings:read`; saving needs `system_settings:write`.
        permission: 'system_settings:read',
      },
      {
        title: 'Web search',
        description: 'Let the Data Agent search the web for outside context.',
        Icon: PublicOutlinedIcon,
        path: '/admin/settings/web-search',
        // GET /api/system-settings needs `system_settings:read`; saving needs `system_settings:write`.
        permission: 'system_settings:read',
      },
      {
        title: 'AI clients (MCP)',
        description: 'Let ChatGPT, Claude and Copilot connect over MCP, and manage their OAuth clients.',
        Icon: ExtensionOutlinedIcon,
        path: '/admin/settings/ai-clients',
        // `oauth_clients:read` is what GET /api/oauth/clients enforces.
        permission: 'oauth_clients:read',
      },
      {
        title: 'Benchmarks',
        description: 'Measure the Data Agent and the ontology behind it.',
        Icon: FactCheckOutlinedIcon,
        path: '/admin/settings/benchmarks',
        // `benchmarks:read` is what GET /api/benchmarks and /api/benchmarks/suites enforce;
        // starting checks and benchmarks needs `benchmarks:run` (the page hides those actions).
        permission: 'benchmarks:read',
      },
      {
        title: 'Answers',
        description: 'See what people asked, check the answers and save the good ones as verified queries.',
        Icon: QuestionAnswerOutlinedIcon,
        path: '/admin/settings/answers',
        // `data_agent:diagnostics` is what GET /api/ontologies/:id/answers and its downloads enforce.
        permission: 'data_agent:diagnostics',
      },
      {
        title: 'AI usage',
        description: 'Tokens by person, feature, model and token type.',
        Icon: BarChartOutlinedIcon,
        path: AI_USAGE_PATH,
        // `ai_usage:read` is what GET /api/ai-usage/summary, /users and /export enforce.
        permission: 'ai_usage:read',
      },
      {
        title: 'Token budgets',
        description: 'Daily token caps and how long usage is kept.',
        Icon: SpeedOutlinedIcon,
        path: '/admin/settings/token-budgets',
        permission: 'system_settings:read',
      },
    ],
  },
  {
    label: 'Platform',
    cards: [
      {
        title: 'Interface',
        description: 'Interface options for every user.',
        Icon: DashboardCustomizeOutlinedIcon,
        path: '/admin/settings/interface',
        permission: 'system_settings:read',
      },
      {
        title: 'Sample data',
        description: 'Install Adventure Works to try Knecta, and remove it again.',
        Icon: DatasetOutlinedIcon,
        path: SAMPLE_DATA_PATH,
        // `system_settings:read` is what GET /api/sample-data enforces.
        permission: 'system_settings:read',
      },
      {
        title: 'Change history',
        description: 'How long Knecta keeps the versions of semantic models and business ontologies.',
        Icon: HistoryOutlinedIcon,
        path: '/admin/settings/change-history',
        // `system_settings:read` is what GET /api/system-settings and GET /api/change-history/stats
        // enforce; saving needs `system_settings:write`.
        permission: 'system_settings:read',
      },
      {
        title: 'API reference',
        description: 'Show or hide the documentation of the API.',
        Icon: ApiOutlinedIcon,
        path: '/admin/settings/api-reference',
        // GET /api/system-settings needs `system_settings:read`; saving needs `system_settings:write`.
        permission: 'system_settings:read',
      },
      {
        title: 'About',
        description: 'Which commit of the source code is deployed here.',
        Icon: InfoOutlinedIcon,
        path: '/admin/settings/about',
        // `system_settings:read` is what GET /api/admin/about enforces.
        permission: 'system_settings:read',
      },
    ],
  },
];
