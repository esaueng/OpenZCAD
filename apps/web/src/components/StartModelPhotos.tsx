import { useId, useState } from 'react';
import { Box } from 'lucide-react';
import { startModelPhotos, startModelPhotoSize } from '../lib/startModelPhotos';

/**
 * A row of Model library photos under the first run's examples. The wrapper
 * takes only the height the page has left over, and the stylesheet shows the
 * row when that is enough for it (start-screen.css, "Model library photos"):
 * it never lengthens the page, and a photo that is not shown is not fetched.
 */
export function StartModelPhotos() {
  const titleId = useId();
  return (
    <div className="start-models">
      <section className="start-models-row" aria-labelledby={titleId}>
        <h2 id={titleId}>From the Model library</h2>
        <ul>
          {startModelPhotos.map((model) => (
            <li key={model.slug}>
              <a
                className="start-model"
                href={`/models/${model.slug}`}
                title={model.name}
              >
                <ModelPhoto slug={model.slug} />
                <span className="start-model-name">{model.name}</span>
              </a>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/** The name under it says what it shows; without the photo, a part's outline
 *  stands in the same space. */
function ModelPhoto({ slug }: { slug: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="start-model-photo">
      {failed ? (
        <Box size={64} strokeWidth={1} absoluteStrokeWidth aria-hidden="true" />
      ) : (
        <img
          src={`/models/${slug}.webp`}
          {...startModelPhotoSize}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setFailed(true)}
        />
      )}
    </span>
  );
}
