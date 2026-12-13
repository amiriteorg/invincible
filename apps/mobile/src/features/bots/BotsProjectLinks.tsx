/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { StackActions, useNavigation } from "@react-navigation/native";

import { ListSection } from "../../components/ui/ListSection";
import { ListRow } from "../../components/ui/ListRow";
import { useServerConfigs } from "../../state/entities";

/** A way to each given project's bots, in the environments that have Workflows on. */
export function BotsProjectLinks(props: {
  readonly projects: readonly EnvironmentProject[];
  readonly label?: (project: EnvironmentProject) => string;
  readonly description?: (project: EnvironmentProject) => string | undefined;
  readonly footer?: string;
}) {
  const navigation = useNavigation();
  const configs = useServerConfigs();
  const projects = props.projects.filter(
    (project) =>
      project.archivedAt == null &&
      configs.get(project.environmentId)?.settings.workflowsEnabled === true,
  );
  if (projects.length === 0) return null;
  return (
    <ListSection
      title="Bots"
      footer={props.footer ?? "Each project's bots, and its room, where messages reach them."}
    >
      {projects.map((project) => (
        <ListRow
          key={`${project.environmentId}:${project.id}`}
          icon="person.2"
          label={props.label?.(project) ?? project.title}
          description={props.description ? props.description(project) : project.workspaceRoot}
          onPress={() =>
            navigation.dispatch(
              StackActions.push("Bots", {
                environmentId: project.environmentId,
                project: project.workspaceRoot,
              }),
            )
          }
        />
      ))}
    </ListSection>
  );
}
