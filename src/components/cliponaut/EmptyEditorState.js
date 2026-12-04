import { AttachmentControls } from "@/components/cliponaut/AttachmentControls";
import { PromptComposer } from "@/components/cliponaut/PromptComposer";
import { PromptSuggestions } from "@/components/cliponaut/PromptSuggestions";
import Link from "next/link";

export function EmptyEditorState({
  prompt,
  onPromptChange,
  onSelectVideo,
  onSelectImages,
  onSelectSuggestion,
  imageCount,
  error,
  disabled = false,
}) {
  return (
    <section className="cliponaut-empty-state" aria-labelledby="editor-heading">
      <div className="cliponaut-hero-copy">
        <p className="cliponaut-eyebrow">ChatGPT for video editing</p>
        <h1 id="editor-heading">What would you like to edit?</h1>
        <p className="cliponaut-intro">
          Upload your clips, describe your edit, and let AI handle the rest.
        </p>
      </div>

      <div className="cliponaut-composer-area">
        <Link className="cliponaut-primary-button" href="/editor">Start editing in Cliponaut</Link>
        <AttachmentControls
          onSelectVideo={onSelectVideo}
          onSelectImages={onSelectImages}
          imageCount={imageCount}
          disabled={disabled}
        />
        <PromptSuggestions onSelect={onSelectSuggestion} />
        <PromptComposer prompt={prompt} onPromptChange={onPromptChange} disabled={disabled} />
        {error ? <p className="cliponaut-empty-editor-error" role="alert">{error}</p> : null}
        <p className="cliponaut-composer-note">Upload a video to start editing. Short clips work best.</p>
      </div>
    </section>
  );
}
