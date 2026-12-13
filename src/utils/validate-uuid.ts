import { validate, version } from "uuid";

export async function validateUuid(maybeUuid: string) {
	const cleanedUpMaybeUuid = maybeUuid.replace(
		/^['"]?([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})['"]?$/,
		"$1",
	);

	if (validate(cleanedUpMaybeUuid) && version(cleanedUpMaybeUuid) === 4) {
		return cleanedUpMaybeUuid;
	}

	const message: string = "String not a valid UUID: " + maybeUuid;

	throw new Error(message);
}
