/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import { StackActions, useNavigation } from "@react-navigation/native";

import { ListSection } from "../../components/ui/ListSection";
import { ListRow } from "../../components/ui/ListRow";
import { useProjects, useServerConfigs } from "../../state/entities";

/** The Workflows screen's way to each project's bots, in the environments that have Workflows on. */
export function BotsProjectLinks() {
  const navigation = useNavigation();
  const configs = useServerConfigs();
  const projects = useProjects().filter(
    (project) =>
      project.archivedAt == null &&
      configs.get(project.environmentId)?.settings.workflowsEnabled === true,
  );
  if (projects.length === 0) return null;
  return (
    <ListSection
      title="Bots"
      footer="Each project's bots, and its room, where messages reach them."
    >
      {projects.map((project) => (
        <ListRow
          key={`${project.environmentId}:${project.id}`}
          icon="person.2"
          label={project.title}
          description={project.workspaceRoot}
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
