/**
 * The place to give a file: drop it, or press the button. Used by the Excel
 * import, by "New ontology" from a file (#1295) and, for several files at
 * once (`onFiles`), by the generation context (#1337). `row` is the compact look
 * of "New ontology"; on a phone there is no dropping and the whole area is the
 * button. `list` is a section with the button on its heading line and the files
 * below it (`children`): files are dropped anywhere on it.
 */
import { useId, useRef, useState, type ChangeEvent, type DragEvent, type ReactNode } from 'react';
import { Box, Button, ButtonBase, Typography } from '@mui/material';
import { Add as AddIcon, UploadOutlined as UploadIcon } from '@mui/icons-material';
import { formatBytes } from '../../utils/formatBytes';

interface FileDropAreaProps {
  /** `centered` is the Excel import; `row` the line with an icon and the button at the right; `list` a section around the files. */
  layout?: 'centered' | 'row' | 'list';
  /** On a phone: the whole area opens the file chooser. */
  tapOnly?: boolean;
  icon?: ReactNode;
  title: string;
  hint: string;
  accept: string;
  /** Accessible name of the file input. */
  inputLabel: string;
  disabled?: boolean;
  testId?: string;
  onFile?: (file: File) => void;
  /** In place of `onFile`: takes several files at once. */
  onFiles?: (files: File[]) => void;
  /** Under the heading (`list` only). */
  children?: ReactNode;
  /** Words of the button (`list` only). */
  buttonLabel?: string;
  /** The chosen file, shown with its size and "Change" (`row` only). */
  chosen?: File | null;
  chosenIcon?: ReactNode;
}

export function FileDropArea({ layout = 'row', tapOnly, icon, title, hint, accept, inputLabel, disabled, testId, onFile, onFiles, buttonLabel, children, chosen, chosenIcon }: FileDropAreaProps) {
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const hintId = useId();

  const open = () => inputRef.current?.click();
  const take = (list: ArrayLike<File> | undefined) => {
    const files = Array.from(list ?? []);
    if (files.length === 0) return;
    if (onFiles) onFiles(files);
    else onFile?.(files[0]);
  };
  const input = (
    <input
      ref={inputRef}
      hidden
      type="file"
      multiple={onFiles !== undefined}
      accept={accept}
      aria-label={inputLabel}
      disabled={disabled}
      onChange={(e: ChangeEvent<HTMLInputElement>) => {
        const files = [...(e.target.files ?? [])];
        // The same file can be picked again
        e.target.value = '';
        take(files);
      }}
    />
  );
  const drop = tapOnly
    ? {}
    : {
        onDragOver: (e: DragEvent<HTMLElement>) => {
          e.preventDefault();
          if (!disabled) setDragging(true);
        },
        onDragLeave: (e: DragEvent<HTMLElement>) => {
          // Going over a row inside is not leaving
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        },
        onDrop: (e: DragEvent<HTMLElement>) => {
          e.preventDefault();
          setDragging(false);
          if (!disabled) take(e.dataTransfer.files);
        },
      };
  const border = { border: 1, borderColor: dragging ? 'primary.main' : 'divider', bgcolor: dragging ? 'action.hover' : 'transparent', borderRadius: 2 };

  if (layout === 'centered') {
    return (
      <Box data-testid={testId} {...drop} sx={{ ...border, borderStyle: 'dashed', p: 3, textAlign: 'center' }}>
        {icon}
        <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{title}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
          {hint}
        </Typography>
        {/* A real button: a label around a hidden input does not answer Enter or Space */}
        <Button variant="outlined" onClick={open} disabled={disabled} sx={{ minHeight: 44 }}>
          Choose a file
        </Button>
        {input}
      </Box>
    );
  }

  if (layout === 'list') {
    return (
      <Box
        component="section"
        aria-labelledby={titleId}
        data-testid={testId}
        {...drop}
        sx={{
          display: 'flex',
          flexDirection: 'column',
          gap: 1,
          minWidth: 0,
          borderRadius: 1,
          outline: dragging ? '2px dashed' : 'none',
          outlineColor: (t) => t.palette.primary.main,
          outlineOffset: 4,
          bgcolor: dragging ? 'action.hover' : 'transparent',
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2 }}>
          <Typography id={titleId} component="h3" variant="overline" color="text.secondary">
            {title}
          </Typography>
          <Button variant="outlined" startIcon={<AddIcon aria-hidden />} onClick={open} disabled={disabled} aria-describedby={hintId} sx={{ minHeight: 44, flex: 'none' }}>
            {buttonLabel}
          </Button>
        </Box>
        <Typography id={hintId} variant="body2" color="text.secondary">
          {hint}
        </Typography>
        {children}
        {input}
      </Box>
    );
  }

  if (chosen) {
    return (
      <Box data-testid={testId} {...drop} sx={{ ...border, display: 'flex', alignItems: 'center', gap: 1.5, p: 2 }}>
        {chosenIcon}
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{chosen.name}</Typography>
          <Typography variant="body2" color="text.secondary">
            {formatBytes(chosen.size)}
          </Typography>
        </Box>
        <Button onClick={open} disabled={disabled} aria-label="Change the file" sx={{ minHeight: 44 }}>
          Change
        </Button>
        {input}
      </Box>
    );
  }

  const words = (
    <Box sx={{ flex: '1 1 180px', minWidth: 0, textAlign: 'left' }}>
      <Typography id={titleId} component="span" sx={{ display: 'block', fontWeight: 600 }}>
        {title}
      </Typography>
      <Typography id={hintId} component="span" variant="body2" color="text.secondary" sx={{ display: 'block' }}>
        {hint}
      </Typography>
    </Box>
  );
  const lead = <UploadIcon color="primary" aria-hidden />;

  if (tapOnly) {
    return (
      <Box data-testid={testId}>
        <ButtonBase
          onClick={open}
          disabled={disabled}
          focusRipple
          sx={{ ...border, borderStyle: 'dashed', width: '100%', display: 'flex', gap: 2, p: 2.5, minHeight: 88, font: 'inherit', '&.Mui-focusVisible': { outline: 2, outlineColor: 'primary.main', outlineOffset: 2 } }}
        >
          {lead}
          {words}
        </ButtonBase>
        {input}
      </Box>
    );
  }

  return (
    <Box data-testid={testId} role="group" aria-labelledby={titleId} {...drop} sx={{ ...border, borderStyle: 'dashed', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2, p: 2 }}>
      {lead}
      {words}
      <Button variant="outlined" color="inherit" onClick={open} disabled={disabled} aria-describedby={hintId} sx={{ minHeight: 44 }}>
        Choose a file
      </Button>
      {input}
    </Box>
  );
}
