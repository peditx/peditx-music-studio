import { FormEvent, useState } from 'react';
import { X } from 'lucide-react';
import { LanguageMode, TrackType } from './types';
import { t } from './i18n';

interface NewProjectModalProps {
  open: boolean;
  defaultTrack: TrackType;
  language: LanguageMode;
  onClose: () => void;
  onCreate: (payload: {
    track: TrackType;
    name: string;
    description: string;
    targetLabel: string;
  }) => void;
}

export function NewProjectModal({
  open,
  defaultTrack,
  language,
  onClose,
  onCreate,
}: NewProjectModalProps) {
  const copy = t(language);
  const [track, setTrack] = useState<TrackType>(defaultTrack);
  const [name, setName] = useState('');
  const [targetLabel, setTargetLabel] = useState('');
  const [description, setDescription] = useState('');

  if (!open) return null;

  const accentColor = track === 'spoken' ? '#F4F4F5' : '#B4B8C0';

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    onCreate({
      track,
      name: name.trim(),
      targetLabel:
        targetLabel.trim() ||
        (track === 'spoken' ? 'Colloquial Speech' : 'Custom Music Style'),
      description: description.trim(),
    });
    setName('');
    setTargetLabel('');
    setDescription('');
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-xl border border-white/[0.1] bg-[#0D0D0F] shadow-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/[0.08] flex items-center justify-between">
          <h2 className="font-display text-base font-semibold text-[#F1F2F4]">
            {copy.newProject}
          </h2>
          <button
            onClick={onClose}
            className="h-8 w-8 rounded-md flex items-center justify-center text-[#8E96A4] hover:text-white hover:bg-white/[0.06] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          <div>
            <label className="block text-xs font-medium text-[#A1A8B6] mb-2">
              {language === 'fa' ? 'نوع مدل (جداگانه)' : 'Model Category'}
            </label>
            <div className="grid grid-cols-2 gap-2 p-1 rounded-lg bg-[#050506] border border-white/[0.07]">
              <button
                type="button"
                onClick={() => setTrack('spoken')}
                className={`py-2 px-3 rounded-md text-[13px] font-medium transition-colors cursor-pointer ${
                  track === 'spoken'
                    ? 'bg-[#F4F4F5]/15 text-[#F4F4F5]'
                    : 'text-[#8E96A4] hover:text-[#F1F2F4]'
                }`}
              >
                {copy.spokenTrack}
              </button>
              <button
                type="button"
                onClick={() => setTrack('music')}
                className={`py-2 px-3 rounded-md text-[13px] font-medium transition-colors cursor-pointer ${
                  track === 'music'
                    ? 'bg-[#B4B8C0]/15 text-[#B4B8C0]'
                    : 'text-[#8E96A4] hover:text-[#F1F2F4]'
                }`}
              >
                {copy.musicTrack}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#A1A8B6] mb-1.5">
              {language === 'fa' ? 'نام پروژه' : 'Project name'}
            </label>
            <input
              required
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={
                track === 'spoken'
                  ? 'e.g. Isfahan Street Dialogue'
                  : 'e.g. Deep House Late Night'
              }
              className="w-full h-10 px-3.5 rounded-lg bg-[#050506] border border-white/[0.1] text-sm text-[#F1F2F4] placeholder:text-[#5F6674] focus:outline-none focus:border-white/[0.25]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[#A1A8B6] mb-1.5">
              {track === 'spoken'
                ? language === 'fa'
                  ? 'زبان و لهجه هدف'
                  : 'Target language & dialect'
                : language === 'fa'
                  ? 'سبک، تمپو یا گام هدف'
                  : 'Target genre, BPM or key'}
            </label>
            <input
              type="text"
              value={targetLabel}
              onChange={(e) => setTargetLabel(e.target.value)}
              placeholder={
                track === 'spoken'
                  ? 'e.g. Persian · Casual conversational'
                  : 'e.g. Deep House · 122 BPM · A Minor'
              }
              className="w-full h-10 px-3.5 rounded-lg bg-[#050506] border border-white/[0.1] text-sm text-[#F1F2F4] placeholder:text-[#5F6674] focus:outline-none focus:border-white/[0.25]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[#A1A8B6] mb-1.5">
              {language === 'fa' ? 'توضیحات کوتاه' : 'Description'}
            </label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={
                track === 'spoken'
                  ? 'Describe accent, speaking style, or video sources...'
                  : 'Describe instrumentation, mood, and mix texture...'
              }
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#050506] border border-white/[0.1] text-sm text-[#F1F2F4] placeholder:text-[#5F6674] focus:outline-none focus:border-white/[0.25] resize-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg text-[13px] font-medium text-[#A1A8B6] hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
            >
              {copy.cancel}
            </button>
            <button
              type="submit"
              className="px-5 py-2 rounded-lg text-[13px] font-medium text-[#050506] transition-opacity hover:opacity-90 cursor-pointer"
              style={{ backgroundColor: accentColor }}
            >
              {copy.create}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
