import React from 'react';

interface ConfirmFourChEraseModalProps {
  open: boolean;
  message: string;
  onCancel: () => void;
  onConfirmEraseAndRecord: () => void;
}

export const ConfirmFourChEraseModal: React.FC<ConfirmFourChEraseModalProps> = ({
  open,
  message,
  onCancel,
  onConfirmEraseAndRecord,
}) => {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="four-ch-erase-title"
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
    >
      <div className="w-full max-w-md rounded-[4px] bg-[#191c22] border border-red-500/40 p-5 shadow-2xl">
        <h2 id="four-ch-erase-title" className="text-base font-display font-bold text-red-300">
          Confirmar borrado destructivo (4 CH REC)
        </h2>
        <p className="mt-2 text-sm text-stone-300 leading-relaxed">{message}</p>
        <p className="mt-2 text-xs font-mono text-stone-400">
          En el TASCAM 244, el modo 4 CH REC graba directo 1→1, 2→2, 3→3, 4→4 sin overdubbing y activa el cabezal de borrado en las cuatro pistas.
        </p>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 text-xs font-medium bg-[#272b34] text-stone-200 rounded-[3px] hover:bg-[#323844] cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={onConfirmEraseAndRecord}
            className="px-4 py-2 text-xs font-bold bg-red-600 text-white rounded-[3px] hover:bg-red-500 cursor-pointer"
          >
            Borrar 4 pistas y grabar
          </button>
        </div>
      </div>
    </div>
  );
};
