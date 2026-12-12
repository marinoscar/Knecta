import { useState, useEffect } from 'react';
import {
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TablePagination,
  TextField,
  Button,
  IconButton,
  Chip,
  Box,
  Typography,
  Tooltip,
  CircularProgress,
} from '@mui/material';
import { Delete as DeleteIcon, Add as AddIcon } from '@mui/icons-material';
import { useAllowlist } from '../../hooks/useAllowlist';
import { AddEmailDialog } from './AddEmailDialog';
import type { AllowedEmailEntry } from '../../types';
import { ErrorBanner, useConfirm } from '../../ui';

export function AllowlistTable() {
  const {
    entries,
    total,
    isLoading,
    error,
    fetchAllowlist,
    addEmail,
    removeEmail,
  } = useAllowlist();

  const confirm = useConfirm();
  const [search, setSearch] = useState('');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [currentPage, setCurrentPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(10);

  // Fetch data on mount and when pagination changes
  useEffect(() => {
    fetchAllowlist({
      page: currentPage + 1,
      pageSize: rowsPerPage,
      search: search || undefined,
    });
  }, [currentPage, rowsPerPage, search, fetchAllowlist]);

  const handleSearchChange = (value: string) => {
    setSearch(value);
    setCurrentPage(0); // Reset to first page on search
  };

  const handleChangePage = (_: unknown, newPage: number) => {
    setCurrentPage(newPage);
  };

  const handleChangeRowsPerPage = (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    setRowsPerPage(parseInt(event.target.value, 10));
    setCurrentPage(0);
  };

  const handleRemove = async (entry: AllowedEmailEntry) => {
    const ok = await confirm({
      title: 'Remove email from allowlist',
      body: `Remove ${entry.email} from the allowlist? They will not be able to sign in until added again.`,
      confirmLabel: 'Remove',
      destructive: true,
    });
    if (!ok) return;
    try {
      await removeEmail(entry.id);
    } catch (err) {
      // Error is handled by the hook
    }
  };

  const handleAddEmail = async (email: string, notes?: string) => {
    await addEmail(email, notes);
  };

  const getStatusChip = (entry: AllowedEmailEntry) => {
    if (entry.claimedBy) {
      return <Chip label="Claimed" color="success" size="small" />;
    }
    return <Chip label="Pending" color="warning" size="small" />;
  };

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleString();
  };

  return (
    <Paper variant="outlined" sx={{ width: '100%', overflow: 'hidden' }}>
      <Box
        sx={{
          p: 2,
          display: 'flex',
          flexDirection: { xs: 'column', sm: 'row' },
          gap: 2,
          alignItems: { xs: 'stretch', sm: 'center' },
        }}
      >
        <TextField
          label="Search by email"
          variant="outlined"
          size="small"
          value={search}
          onChange={(e) => handleSearchChange(e.target.value)}
          sx={{ flexGrow: 1 }}
        />
        <Button
          variant="contained"
          startIcon={<AddIcon />}
          onClick={() => setDialogOpen(true)}
          sx={{ minHeight: { xs: 44, sm: 'auto' }, flexShrink: 0 }}
        >
          Add Email
        </Button>
      </Box>

      <Box sx={{ px: 2 }}>
        <ErrorBanner error={error} />
      </Box>

      {isLoading ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', p: 4 }}>
          <CircularProgress />
        </Box>
      ) : entries.length === 0 ? (
        <Box sx={{ p: 4, textAlign: 'center' }}>
          <Typography color="text.secondary">
            {search ? 'No emails found matching your search' : 'No emails in allowlist'}
          </Typography>
        </Box>
      ) : (
        <>
          <TableContainer>
            <Table>
              <TableHead>
                <TableRow>
                  <TableCell>Email</TableCell>
                  <TableCell>Status</TableCell>
                  <TableCell>Added By</TableCell>
                  <TableCell>Added Date</TableCell>
                  <TableCell>Notes</TableCell>
                  <TableCell align="right">Actions</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {entries.map((entry) => (
                  <TableRow key={entry.id} hover>
                    <TableCell>{entry.email}</TableCell>
                    <TableCell>{getStatusChip(entry)}</TableCell>
                    <TableCell>
                      {entry.addedBy ? entry.addedBy.email : 'System'}
                    </TableCell>
                    <TableCell>{formatDate(entry.addedAt)}</TableCell>
                    <TableCell>
                      {entry.notes ? (
                        <Typography variant="body2" sx={{ maxWidth: 200 }}>
                          {entry.notes}
                        </Typography>
                      ) : (
                        <Typography variant="body2" color="text.secondary">
                          -
                        </Typography>
                      )}
                    </TableCell>
                    <TableCell align="right">
                      {entry.claimedBy ? (
                        <Tooltip title="Cannot remove claimed emails">
                          <span>
                            <IconButton size="small" disabled aria-label={`Cannot remove ${entry.email}`}>
                              <DeleteIcon />
                            </IconButton>
                          </span>
                        </Tooltip>
                      ) : (
                        <IconButton
                          size="small"
                          onClick={() => handleRemove(entry)}
                          color="error"
                          aria-label={`Remove ${entry.email}`}
                        >
                          <DeleteIcon />
                        </IconButton>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
          <TablePagination
            component="div"
            count={total}
            page={currentPage}
            onPageChange={handleChangePage}
            rowsPerPage={rowsPerPage}
            onRowsPerPageChange={handleChangeRowsPerPage}
            rowsPerPageOptions={[5, 10, 25, 50]}
          />
        </>
      )}

      <AddEmailDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        onAdd={handleAddEmail}
      />
    </Paper>
  );
}
