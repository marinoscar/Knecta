// The app's own UI kit (ported from the Hexactra Console). Pages compose these.
// A new destructive action asks through `useConfirm()`.
export { PageContainer, type PageContainerProps, type PageWidth } from './PageContainer';
export { PageHeader, PRIMARY_ICON_MAX_LABEL, type PageAction, type PageActionChoice, type PageActionMenu, type PageHeaderProps } from './PageHeader';
export { StatusChip, STATUS_COLOR, STATUS_ICON, isLive, isTerminal, statusLabel, type KnownStatus, type StatusChipProps, type StatusColor } from './StatusChip';
export { ConfirmDialog, ConfirmProvider, useConfirm, type Confirm, type ConfirmDialogProps, type ConfirmOptions } from './ConfirmDialog';
export { EmptyState, type EmptyStateProps } from './EmptyState';
export { ErrorBanner, type ErrorBannerProps } from './ErrorBanner';
export { CATCHES_UP, ConnectionNotice, type ConnectionNoticeProps } from './ConnectionNotice';
export { JobStatusCompact, type JobStatusCompactProps } from './JobStatusCompact';
export { StepProgressCard, type ProgressStep, type StepProgressCardProps } from './StepProgressCard';
export { CardSkeleton, ListSkeleton, type SkeletonProps } from './Skeletons';
export { ResponsiveList, WINDOW_CHUNK, type Column, type ListSelection, type ResponsiveListProps } from './ResponsiveList';
export { useBreakpoint, type Breakpoint } from './useBreakpoint';
export { APP_BAR_HEIGHT, BOTTOM_BAR_HEIGHT, SAFE_AREA_BOTTOM, aboveBottomBar } from './bottomBar';
export { YamlCodeEditor, type YamlCodeEditorProps, type YamlLineMark } from './YamlCodeEditor';
export { SqlCodeEditor, type SqlCodeEditorHandle, type SqlCodeEditorProps, type SqlLineMark } from './SqlCodeEditor';
// Dates and times (docs/specs/TIME-ZONES.md): nothing else formats a date.
export {
  addDays,
  browserTimeZone,
  dayRangeInstants,
  getDisplayTimeZone,
  isValidTimeZone,
  listTimeZones,
  setPreferredTimeZone,
  startOfZonedDay,
  toValidDate,
  useDisplayTimeZone,
  zoneOffsetMinutes,
  zonedDateKey,
  zonedTimeToInstant,
  type DateInput,
} from './timeZone';
export {
  NO_DATE,
  formatCalendarDay,
  formatDate,
  formatDateTime,
  formatDayMonth,
  formatDayTime,
  formatFileDay,
  formatMonth,
  formatOffset,
  formatRelative,
  formatTime,
  formatUtc,
  formatZoneLabel,
  type FormatOptions,
} from './time';
export { DateTime, type DateTimeProps } from './DateTime';
export { RelativeTime, type RelativeTimeProps } from './RelativeTime';
export { TimeZoneNote } from './TimeZoneNote';
// Numbers from data (§8.15): a result column's number is written here.
export {
  exactValueOf,
  fallbackFormat,
  formatNumberCell,
  formatNumberValue,
  compactNumber,
  tickLabeller,
  type NumberFormat,
  type NumberFormatKind,
} from './numberFormat';
