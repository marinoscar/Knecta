import {
  Card,
  CardContent,
  Typography,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Skeleton,
  Box,
} from '@mui/material';
import {
  AccountTree as AccountTreeIcon,
  Hub as HubIcon,
} from '@mui/icons-material';
import { useNavigate } from 'react-router-dom';
import type { SemanticModel, Ontology } from '../../types';
import { formatRelativeTime } from '../../utils/formatRelativeTime';
import { StatusChip } from '../../ui';

interface RecentActivityProps {
  models: SemanticModel[];
  ontologies: Ontology[];
  isLoading?: boolean;
}

type ActivityItem =
  | { type: 'model'; item: SemanticModel; updatedAt: string }
  | { type: 'ontology'; item: Ontology; updatedAt: string };

export function RecentActivity({ models, ontologies, isLoading = false }: RecentActivityProps) {
  const navigate = useNavigate();

  const items: ActivityItem[] = [
    ...models.map((m): ActivityItem => ({ type: 'model', item: m, updatedAt: m.updatedAt })),
    ...ontologies.map((o): ActivityItem => ({ type: 'ontology', item: o, updatedAt: o.updatedAt })),
  ]
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    .slice(0, 5);

  const handleItemClick = (activity: ActivityItem) => {
    if (activity.type === 'model') {
      navigate(`/semantic-models/${activity.item.id}`);
    } else {
      navigate(`/ontologies/${activity.item.id}`);
    }
  };

  return (
    <Card variant="outlined" component="section" aria-label="Recent Activity">
      <CardContent sx={{ p: { xs: 2, sm: 3 }, '&:last-child': { pb: { xs: 2, sm: 3 } } }}>
        <Typography variant="h6" component="h2" sx={{ mb: 1 }}>
          Recent Activity
        </Typography>

        {isLoading ? (
          <Box>
            {[0, 1, 2, 3].map((i) => (
              <Skeleton
                key={i}
                variant="rounded"
                height={48}
                sx={{ mb: 1 }}
              />
            ))}
          </Box>
        ) : items.length === 0 ? (
          <Typography
            color="text.secondary"
            sx={{ py: 3, textAlign: 'center' }}
          >
            No models or ontologies yet.
          </Typography>
        ) : (
          <List disablePadding>
            {items.map((activity) => (
              <ListItemButton
                key={`${activity.type}-${activity.item.id}`}
                onClick={() => handleItemClick(activity)}
                sx={{ gap: 1, px: 1, mx: -1, borderRadius: 1, minHeight: 48 }}
              >
                <ListItemIcon sx={{ minWidth: 36 }}>
                  {activity.type === 'model' ? (
                    <AccountTreeIcon sx={{ color: 'info.main' }} />
                  ) : (
                    <HubIcon sx={{ color: 'success.main' }} />
                  )}
                </ListItemIcon>
                <ListItemText primary={activity.item.name} primaryTypographyProps={{ noWrap: true }} sx={{ minWidth: 0 }} />
                <StatusChip status={activity.item.status} />
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ flexShrink: 0 }}
                >
                  {formatRelativeTime(activity.updatedAt)}
                </Typography>
              </ListItemButton>
            ))}
          </List>
        )}
      </CardContent>
    </Card>
  );
}
