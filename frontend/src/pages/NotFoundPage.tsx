import { Compass } from "lucide-react";
import { Link } from "react-router";
import { EmptyState } from "../components/ui";

export function NotFoundPage() {
  return (
    <EmptyState icon={Compass} tone="neutral" title="Page not found">
      <p>The link may be old, or the page was moved.</p>
      <Link className="mt-3 inline-block font-medium text-brand hover:underline" to="/projects">
        Back to your projects
      </Link>
    </EmptyState>
  );
}
