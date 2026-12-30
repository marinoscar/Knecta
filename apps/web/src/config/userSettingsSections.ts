// The per-user settings hub (`/settings`): its groups and cards, declared once.
// The hub, the app bar's drill-down title and the route table read this array.
// Imports only icons and types, so the shell navigation can import it without a cycle.
import BarChartOutlinedIcon from '@mui/icons-material/BarChartOutlined';
import KeyOutlinedIcon from '@mui/icons-material/KeyOutlined';
import PaletteOutlinedIcon from '@mui/icons-material/PaletteOutlined';
import LinkOutlinedIcon from '@mui/icons-material/LinkOutlined';
import PersonOutlineIcon from '@mui/icons-material/PersonOutline';
import SecurityOutlinedIcon from '@mui/icons-material/SecurityOutlined';
import SmartToyOutlinedIcon from '@mui/icons-material/SmartToyOutlined';
import type { SettingsSectionDef } from '../components/settings/registry';

export const USER_SETTINGS_HUB_PATH = '/settings';
export const USER_SETTINGS_HUB_TITLE = 'Settings';
export const USER_SETTINGS_HUB_SUBTITLE = 'Your profile, appearance and AI preferences.';

/** The person's default AI model (#1394). */
export const AI_MODEL_SETTINGS_PATH = '/settings/ai-model';

export const USER_SETTINGS_SECTIONS: SettingsSectionDef[] = [
  {
    label: 'Account',
    cards: [
      {
        title: 'Profile',
        description: 'Your display name, picture and time zone.',
        Icon: PersonOutlineIcon,
        path: '/settings/profile',
      },
      {
        title: 'Appearance',
        description: 'Light, dark or follow your system.',
        Icon: PaletteOutlinedIcon,
        path: '/settings/appearance',
      },
      {
        // Everyone: password (when password sign-in is on), linked single sign-on
        // accounts and sessions act only on the viewer's own account (issue #391).
        title: 'Sign-in and security',
        description: 'How you sign in to Knecta, and where you are signed in.',
        Icon: SecurityOutlinedIcon,
        path: '/settings/security',
      },
      {
        // Everyone: /api/pat acts only on the viewer's own tokens.
        title: 'Access tokens',
        description: 'Personal access tokens for the API, CLI and scripts.',
        Icon: KeyOutlinedIcon,
        path: '/settings/tokens',
      },
    ],
  },
  {
    label: 'AI',
    cards: [
      {
        // Shown to a person with a choice of models only (`UserSettingsHubPage`).
        title: 'AI model',
        description: 'The model your new questions start with.',
        Icon: SmartToyOutlinedIcon,
        path: AI_MODEL_SETTINGS_PATH,
      },
      {
        // Everyone: GET /api/ai-usage/me answers with the viewer's own figures only.
        title: 'AI usage',
        description: 'The tokens you used and your daily limit.',
        Icon: BarChartOutlinedIcon,
        path: '/settings/ai-usage',
      },
      {
        // Everyone: GET/DELETE /api/oauth/grants act only on the viewer's own grants.
        title: 'Connected apps',
        description: 'AI apps you allowed to use your account, such as ChatGPT, Claude or Copilot.',
        Icon: LinkOutlinedIcon,
        path: '/settings/connected-apps',
      },
    ],
  },
];
