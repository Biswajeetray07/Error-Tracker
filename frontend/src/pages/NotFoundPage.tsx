import { Link } from "react-router";
import { EmptyState } from "../components/ui";

export function NotFoundPage() {
  return (
    <EmptyState title="Page not found">
      <Link className="text-indigo-600 hover:underline" to="/">
        Back to your projects
      </Link>
    </EmptyState>
  );
}
