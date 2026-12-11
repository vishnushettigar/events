import { calculateAge, getAgeCategory, isExcludedAgeCategory, isUnlimitedAgeCategory } from '../utils/ageUtils.js';
import prisma from '../utils/prismaClient.js';
import { getBibNumber } from '../constants.js';

// Register participant using SQLite's built-in serialization
//indiviual event registration
async function registerParticipant(user_id, event_id, temple_id) {
  // Check if individual event registration deadline has passed
  const lastDateSetting = await prisma.settings.findUnique({
    where: { name: 'REG_LAST_DATE_INDIVIDUAL' }
  });

  console.log('Registration deadline check:', {
    settingFound: !!lastDateSetting,
    settingValue: lastDateSetting?.value
  });

  if (lastDateSetting && lastDateSetting.value) {
    try {
      // Parse the date string (format: 'YYYY-MM-DD' or 'YYYY-M-D')
      // Create date in local timezone to avoid timezone issues
      const dateParts = lastDateSetting.value.split('-');
      if (dateParts.length === 3) {
        const year = parseInt(dateParts[0], 10);
        const month = parseInt(dateParts[1], 10) - 1; // Month is 0-indexed
        const day = parseInt(dateParts[2], 10);
        
        // Validate parsed values
        if (isNaN(year) || isNaN(month) || isNaN(day)) {
          console.error('Invalid date values:', { year, month, day, original: lastDateSetting.value });
          throw new Error('Invalid date format in registration deadline');
        }
        
        // Create last date at end of day (23:59:59) for comparison
        const lastDate = new Date(year, month, day, 23, 59, 59, 999);
        const currentDate = new Date();
        
        // Compare dates at day level (ignore time) using local timezone
        // Create dates in local timezone to avoid timezone conversion issues
        const lastDateOnly = new Date(year, month, day);
        lastDateOnly.setHours(0, 0, 0, 0); // Set to start of day for comparison
        
        const currentDateOnly = new Date();
        currentDateOnly.setHours(0, 0, 0, 0); // Set to start of day for comparison
        
        // Format dates for logging (YYYY-MM-DD)
        const lastDateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const currentDateStr = `${currentDateOnly.getFullYear()}-${String(currentDateOnly.getMonth() + 1).padStart(2, '0')}-${String(currentDateOnly.getDate()).padStart(2, '0')}`;
        
        console.log('Date comparison:', {
          lastDateString: lastDateSetting.value,
          lastDateParsed: lastDateStr,
          currentDateStr: currentDateStr,
          lastDateTimestamp: lastDateOnly.getTime(),
          currentDateTimestamp: currentDateOnly.getTime(),
          isAfterDeadline: currentDateOnly >= lastDateOnly
        });

        // Block registration if current date is AFTER or EQUAL TO the last date
        // This blocks registration on the last date itself and after
        if (currentDateOnly > lastDateOnly) {
          const formattedDate = `${String(day).padStart(2, '0')}/${String(month + 1).padStart(2, '0')}/${year}`;
          throw new Error(`Individual event registration closed. The last date for registration was ${formattedDate}.`);
        }
      } else {
        console.error('Invalid date format - expected YYYY-MM-DD, got:', lastDateSetting.value);
        throw new Error('Invalid date format in registration deadline');
      }
    } catch (dateError) {
      // If date parsing fails, log and block registration for safety
      console.error('Error parsing registration deadline date:', dateError);
      // Re-throw the error to block registration if date parsing fails
      throw dateError;
    }
  } else {
    console.log('No registration deadline setting found - allowing registration');
  }

  // Use SQLite's built-in serialization - all writes are automatically serialized
  return await prisma.$transaction(async (tx) => {
    const currentYear = new Date().getFullYear();

    // First check if user has already registered for 3 events in the current year
    const existingRegistrations = await tx.ind_event_registration.findMany({
      where: {
        user_id: user_id,
        is_deleted: false,
        year: currentYear,
        status: {
          in: ['PENDING', 'ACCEPTED']
        }
      }
    });

    if (existingRegistrations.length >= 3) {
      throw new Error('You can only register for a maximum of 3 events. Please cancel one of your existing registrations to register for a new event.');
    }

     // Check if user exists
    const user = await tx.profile.findUnique({
      where: { id: user_id },
      select: { id: true }
    });

    if (!user) {
      throw new Error('User not found');
    }

    // Check if event exists and get age category
    const event = await tx.mst_event.findUnique({
      where: { id: event_id },
      include: {
        age_category: true
      }
    });

    if (!event) {
      throw new Error('Event not found');
    }

    // Check if already registered for this specific event in the current year
    const existingRegistration = await tx.ind_event_registration.findFirst({
      where: {
        user_id: user_id,
        event_id: event_id,
        year: currentYear,
        is_deleted: false
      }
    });

    if (existingRegistration) {
      throw new Error('Already registered for this event');
    }

    // Check if this age category has unlimited participants (0-5, 6-10, 71+)
    const isUnlimitedCategory = isUnlimitedAgeCategory(event.age_category.name);

    let registration;

    if (isUnlimitedCategory) {
      // For unlimited age categories, create registration directly as ACCEPTED
      registration = await tx.ind_event_registration.create({
        data: {
          year: new Date().getFullYear(),
          user_id: user_id,
          event_id: event_id,
          status: 'ACCEPTED',
          is_deleted: false
        }
      });
    } else {
      // For limited age categories, use the existing 3-participant limit logic
      // Create registration as PENDING first (this always succeeds)
      registration = await tx.ind_event_registration.create({
        data: {
          year: new Date().getFullYear(),
          user_id: user_id,
          event_id: event_id,
          status: 'PENDING',
          is_deleted: false
        }
      });

      // Now atomically try to promote to ACCEPTED using a single query
      // This query will only update if we have less than 3 ACCEPTED registrations in the current year
      const updateResult = await tx.$executeRaw`
        UPDATE Ind_event_registration 
        SET status = 'ACCEPTED'
        WHERE id = ${registration.id}
          AND (
            SELECT COUNT(*) 
            FROM Ind_event_registration ier2
            JOIN Profile p2 ON ier2.user_id = p2.id
            WHERE ier2.event_id = ${event_id}
              AND ier2.is_deleted = false
              AND ier2.status = 'ACCEPTED'
              AND ier2.year = ${currentYear}
              AND p2.temple_id = ${temple_id}
          ) < 3
      `;

      // Check if the update was successful
      const status = updateResult > 0 ? 'ACCEPTED' : 'PENDING';
      registration.status = status;
    }

    // Create audit log
    await tx.audit_log.create({
      data: {
        user_id: user_id,
        action: 'REGISTER_EVENT',
        table_name: 'Ind_event_registration',
        record_id: registration.id,
        new_value: JSON.stringify(registration)
      }
    });

    return registration;
  }, {
    isolationLevel: 'Serializable',
    timeout: 10000 // 10 second timeout
  });
}
//cancel registration
async function unregisterParticipant(user_id, event_id) {
  try {
    console.log('Unregistering participant:', { user_id, event_id });

    // Check if individual event cancellation deadline has passed
    const lastDateSetting = await prisma.settings.findUnique({
      where: { name: 'REG_LAST_DATE_INDIVIDUAL' }
    });

    console.log('Cancellation deadline check:', {
      settingFound: !!lastDateSetting,
      settingValue: lastDateSetting?.value
    });

    if (lastDateSetting && lastDateSetting.value) {
      try {
        // Parse the date string (format: 'YYYY-MM-DD' or 'YYYY-M-D')
        // Create date in local timezone to avoid timezone issues
        const dateParts = lastDateSetting.value.split('-');
        if (dateParts.length === 3) {
          const year = parseInt(dateParts[0], 10);
          const month = parseInt(dateParts[1], 10) - 1; // Month is 0-indexed
          const day = parseInt(dateParts[2], 10);
          
          // Validate parsed values
          if (isNaN(year) || isNaN(month) || isNaN(day)) {
            console.error('Invalid date values:', { year, month, day, original: lastDateSetting.value });
            throw new Error('Invalid date format in cancellation deadline');
          }
          
          // Compare dates at day level (ignore time) using local timezone
          // Create dates in local timezone to avoid timezone conversion issues
          const lastDateOnly = new Date(year, month, day);
          lastDateOnly.setHours(0, 0, 0, 0); // Set to start of day for comparison
          
          const currentDateOnly = new Date();
          currentDateOnly.setHours(0, 0, 0, 0); // Set to start of day for comparison
          
          // Format dates for logging (YYYY-MM-DD)
          const lastDateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          const currentDateStr = `${currentDateOnly.getFullYear()}-${String(currentDateOnly.getMonth() + 1).padStart(2, '0')}-${String(currentDateOnly.getDate()).padStart(2, '0')}`;
          
          console.log('Date comparison:', {
            lastDateString: lastDateSetting.value,
            lastDateParsed: lastDateStr,
            currentDateStr: currentDateStr,
            lastDateTimestamp: lastDateOnly.getTime(),
            currentDateTimestamp: currentDateOnly.getTime(),
            isAfterDeadline: currentDateOnly > lastDateOnly
          });

          // Block cancellation if current date is AFTER the last date
          // This blocks cancellation after the last date
          if (currentDateOnly > lastDateOnly) {
            const formattedDate = `${String(day).padStart(2, '0')}/${String(month + 1).padStart(2, '0')}/${year}`;
            throw new Error(`Event registration cancellation closed. The last date for cancellation was ${formattedDate}.`);
          }
        } else {
          console.error('Invalid date format - expected YYYY-MM-DD, got:', lastDateSetting.value);
          throw new Error('Invalid date format in cancellation deadline');
        }
      } catch (dateError) {
        // If date parsing fails, log and block cancellation for safety
        console.error('Error parsing cancellation deadline date:', dateError);
        // Re-throw the error to block cancellation if date parsing fails
        throw dateError;
      }
    } else {
      console.log('No cancellation deadline setting found - allowing cancellation');
    }

    const currentYear = new Date().getFullYear();

    // Check if registration exists for the current year
    const existingRegistration = await prisma.ind_event_registration.findFirst({
      where: {
        user_id: user_id,
        event_id: event_id,
        year: currentYear,
        is_deleted: false
      }
    });

    if (!existingRegistration) {
      throw new Error('Registration not found or already cancelled');
    }

    // Actually delete the registration record
    await prisma.ind_event_registration.delete({
      where: {
        id: existingRegistration.id
      }
    });

    console.log('Registration deleted successfully');
    return {
      success: true,
      message: 'Registration cancelled successfully'
    };
  } catch (error) {
    console.error('Error in unregisterParticipant:', error);
    throw error;
  }
}

async function registerTeamEvent(temple_id, event_id, member_user_ids, year = null) {
  // Check if team event registration deadline has passed
  const lastDateSetting = await prisma.settings.findUnique({
    where: { name: 'REG_LAST_DATE_TEAM' }
  });

  console.log('Team registration deadline check:', {
    settingFound: !!lastDateSetting,
    settingValue: lastDateSetting?.value
  });

  if (lastDateSetting && lastDateSetting.value) {
    try {
      // Parse the date string (format: 'YYYY-MM-DD' or 'YYYY-M-D')
      // Create date in local timezone to avoid timezone issues
      const dateParts = lastDateSetting.value.split('-');
      if (dateParts.length === 3) {
        const year = parseInt(dateParts[0], 10);
        const month = parseInt(dateParts[1], 10) - 1; // Month is 0-indexed
        const day = parseInt(dateParts[2], 10);
        
        // Validate parsed values
        if (isNaN(year) || isNaN(month) || isNaN(day)) {
          console.error('Invalid date values:', { year, month, day, original: lastDateSetting.value });
          throw new Error('Invalid date format in team registration deadline');
        }
        
        // Compare dates at day level (ignore time) using local timezone
        // Create dates in local timezone to avoid timezone conversion issues
        const lastDateOnly = new Date(year, month, day);
        lastDateOnly.setHours(0, 0, 0, 0); // Set to start of day for comparison
        
        const currentDateOnly = new Date();
        currentDateOnly.setHours(0, 0, 0, 0); // Set to start of day for comparison
        
        // Format dates for logging (YYYY-MM-DD)
        const lastDateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const currentDateStr = `${currentDateOnly.getFullYear()}-${String(currentDateOnly.getMonth() + 1).padStart(2, '0')}-${String(currentDateOnly.getDate()).padStart(2, '0')}`;
        
        console.log('Team registration date comparison:', {
          lastDateString: lastDateSetting.value,
          lastDateParsed: lastDateStr,
          currentDateStr: currentDateStr,
          lastDateTimestamp: lastDateOnly.getTime(),
          currentDateTimestamp: currentDateOnly.getTime(),
          isAfterDeadline: currentDateOnly > lastDateOnly
        });

        // Block team registration if current date is AFTER the last date
        // This blocks team registration after the last date
        if (currentDateOnly > lastDateOnly) {
          throw new Error(`Team event registration closed. The last date for team registration was ${lastDateSetting.value}.`);
        }
      } else {
        console.error('Invalid date format - expected YYYY-MM-DD, got:', lastDateSetting.value);
        throw new Error('Invalid date format in team registration deadline');
      }
    } catch (dateError) {
      // If date parsing fails, log and block team registration for safety
      console.error('Error parsing team registration deadline date:', dateError);
      // Re-throw the error to block team registration if date parsing fails
      throw dateError;
    }
  } else {
    console.log('No team registration deadline setting found - allowing team registration');
  }

  try {
    console.log('registerTeamEvent called with:', { temple_id, event_id, member_user_ids });

    if (!Array.isArray(member_user_ids) || member_user_ids.length === 0) {
      throw new Error('A team must have at least one member');
    }
    if (new Set(member_user_ids).size !== member_user_ids.length) {
      throw new Error('Duplicate member IDs in team');
    }

  // Verify all members belong to the same temple
  const members = await prisma.profile.findMany({
    where: {
      id: { in: member_user_ids }
    },
      select: { temple_id: true, id: true }
  });

    console.log('Found members:', members);

    // Check if all requested members were found
    if (members.length !== member_user_ids.length) {
      const foundIds = members.map(m => m.id);
      const missingIds = member_user_ids.filter(id => !foundIds.includes(id));
      throw new Error(`Some member IDs not found: ${missingIds.join(', ')}`);
    }

  const invalidMembers = members.filter(member => member.temple_id !== temple_id);
  if (invalidMembers.length > 0) {
      throw new Error(`All team members must belong to the same temple. Invalid members: ${invalidMembers.map(m => m.id).join(', ')}`);
  }

    // Verify the event exists
  const event = await prisma.mst_event.findUnique({
      where: { id: event_id },
      include: { event_type: true }
  });

    console.log('Found event:', event);

  if (!event) {
      throw new Error(`Event with ID ${event_id} not found`);
  }

    if (event.event_type?.type !== 'TEAM') {
      throw new Error('This is not a team event');
    }

    const currentYear = year ? parseInt(year) : new Date().getFullYear();

    // A user may play in several team events, but only once per event per year
    // (relevant for MIXED events, where a temple can field multiple teams).
    const sameEventTeams = await prisma.team_event_registration.findMany({
      where: { event_id, year: currentYear, is_deleted: false },
      select: { member_user_ids: true }
    });
    const taken = new Set(
      sameEventTeams.flatMap(t => (t.member_user_ids || '').split(',').map(x => parseInt(x, 10)))
    );
    const clash = member_user_ids.filter(id => taken.has(id));
    if (clash.length > 0) {
      throw new Error(`Members already in another team for this event: ${clash.join(', ')}`);
    }

    // Check if team is already registered for this event
    // For mixed gender events (MIXED), allow multiple teams per temple
    // For single gender events (MALE/FEMALE), only allow one team per temple
    if (event.gender !== 'MIXED') {
      const existingRegistration = await prisma.team_event_registration.findFirst({
        where: {
          temple_id: temple_id,
          event_id: event_id,
          year: currentYear,
          is_deleted: false
        }
      });

      if (existingRegistration) {
        throw new Error('Team already registered for this event');
      }
    }

    console.log('Creating team registration...');

    // For mixed gender events, check the count of ACCEPTED teams (limit: 3)
    let registrationStatus = 'ACCEPTED';
    if (event.gender === 'MIXED') {
      const acceptedTeamsCount = await prisma.team_event_registration.count({
        where: {
          temple_id: temple_id,
          event_id: event_id,
          year: currentYear,
          is_deleted: false,
          status: 'ACCEPTED'
        }
      });
      
      console.log('MIXED event - Current accepted teams count:', acceptedTeamsCount);
      
      // If already 3 or more ACCEPTED teams, set new registration to PENDING
      if (acceptedTeamsCount >= 3) {
        registrationStatus = 'PENDING';
        console.log('Setting registration status to PENDING (limit reached)');
      }
    }

  const registration = await prisma.team_event_registration.create({
    data: {
      year: currentYear,
      temple_id,
      event_id,
        member_user_ids: member_user_ids.join(','),
        status: registrationStatus
    }
  });

    console.log('Team registration created:', registration);

  // Log the action
  await prisma.audit_log.create({
    data: {
      user_id: member_user_ids[0], // Log with first member's ID
      action: 'REGISTER_TEAM',
        table_name: 'Team_event_registration',
        record_id: registration.id,
        new_value: JSON.stringify(registration)
    }
  });

    console.log('Audit log created successfully');

  return registration;
  } catch (error) {
    console.error('Error in registerTeamEvent:', error);
    throw error;
  }
}

async function updateEventResult(event_id, result_id, staff_user_id) {
  // Get event details
  const event = await prisma.mst_event.findUnique({
    where: { id: event_id },
    select: { temple_id: true }
  });

  if (!event) {
    throw new Error('Event not found');
  }

  // Verify the staff member exists
  const staffMember = await prisma.profile.findUnique({
    where: { id: staff_user_id },
    select: { role_id: true }
  });

  if (!staffMember) {
    throw new Error('Staff member not found');
  }

  // Staff can update results for any temple
  const updatedEvent = await prisma.ind_event_registration.update({
    where: { id: event_id },
    data: { event_result_id: result_id }
  });

  // Log the action
  await prisma.audit_log.create({
    data: {
      user_id: staff_user_id,
      action: 'UPDATE_RESULT',
      details: `Updated result for event ${event_id}`
    }
  });

  return updatedEvent;
}

// Update registration status for temple admin
async function updateRegistrationStatus(registration_id, status, temple_admin_id) {
  // Check if status update deadline has passed
  const lastDateSetting = await prisma.settings.findUnique({
    where: { name: 'LAST_DATE_STATUS_UPDATE' }
  });

  console.log('Status update deadline check:', {
    settingFound: !!lastDateSetting,
    settingValue: lastDateSetting?.value
  });

  if (lastDateSetting && lastDateSetting.value) {
    try {
      // Parse the date string (format: 'YYYY-MM-DD' or 'YYYY-M-D')
      // Create date in local timezone to avoid timezone issues
      const dateParts = lastDateSetting.value.split('-');
      if (dateParts.length === 3) {
        const year = parseInt(dateParts[0], 10);
        const month = parseInt(dateParts[1], 10) - 1; // Month is 0-indexed
        const day = parseInt(dateParts[2], 10);
        
        // Validate parsed values
        if (isNaN(year) || isNaN(month) || isNaN(day)) {
          console.error('Invalid date values:', { year, month, day, original: lastDateSetting.value });
          throw new Error('Invalid date format in status update deadline');
        }
        
        // Compare dates at day level (ignore time) using local timezone
        // Create dates in local timezone to avoid timezone conversion issues
        const lastDateOnly = new Date(year, month, day);
        lastDateOnly.setHours(0, 0, 0, 0); // Set to start of day for comparison
        
        const currentDateOnly = new Date();
        currentDateOnly.setHours(0, 0, 0, 0); // Set to start of day for comparison
        
        // Format dates for logging (YYYY-MM-DD)
        const lastDateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const currentDateStr = `${currentDateOnly.getFullYear()}-${String(currentDateOnly.getMonth() + 1).padStart(2, '0')}-${String(currentDateOnly.getDate()).padStart(2, '0')}`;
        
        console.log('Status update date comparison:', {
          lastDateString: lastDateSetting.value,
          lastDateParsed: lastDateStr,
          currentDateStr: currentDateStr,
          lastDateTimestamp: lastDateOnly.getTime(),
          currentDateTimestamp: currentDateOnly.getTime(),
          isAfterDeadline: currentDateOnly > lastDateOnly
        });

        // Block status update if current date is AFTER the last date
        // This blocks status updates after the last date
        if (currentDateOnly > lastDateOnly) {
          throw new Error(`Status update deadline has passed. The last date for status updates was ${lastDateSetting.value}.`);
        }
      } else {
        console.error('Invalid date format - expected YYYY-MM-DD, got:', lastDateSetting.value);
        throw new Error('Invalid date format in status update deadline');
      }
    } catch (dateError) {
      // If date parsing fails, log and block status update for safety
      console.error('Error parsing status update deadline date:', dateError);
      // Re-throw the error to block status update if date parsing fails
      throw dateError;
    }
  } else {
    console.log('No status update deadline setting found - allowing status update');
  }

  // Use transaction to ensure atomicity and prevent race conditions
  return await prisma.$transaction(async (tx) => {
    // Verify the temple admin exists and has the correct role
    const admin = await tx.profile.findUnique({
      where: { user_id: temple_admin_id },
      select: { role_id: true, temple_id: true }
    });

    if (!admin || admin.role_id !== 2) { // Assuming 2 is TEMPLE_ADMIN role_id
      throw new Error('Unauthorized: Only temple admins can update registration status');
    }

    // Get the registration details
    const registration = await tx.ind_event_registration.findUnique({
      where: { id: registration_id },
      include: {
        user: {
          select: { temple_id: true }
        },
        event: {
          select: { id: true }
        }
      }
    });

    if (!registration) {
      throw new Error('Registration not found');
    }

    // Verify the temple admin belongs to the same temple as the user
    if (admin.temple_id !== registration.user.temple_id) {
      throw new Error('Unauthorized: Cannot manage registrations from other temples');
    }

    // Registrations from previous years are read-only
    if (registration.year !== new Date().getFullYear()) {
      throw new Error('Unauthorized: Cannot modify registrations from a non-current year');
    }

    // Map the status to the correct enum value
    let mappedStatus;
    switch (status.toUpperCase()) {
      case 'APPROVED':
        mappedStatus = 'ACCEPTED';
        break;
      case 'REJECTED':
        mappedStatus = 'DECLINED';
        break;
      case 'PENDING':
        mappedStatus = 'PENDING';
        break;
      default:
        throw new Error('Invalid status. Must be one of: PENDING, APPROVED, REJECTED');
    }

    // If trying to set status to ACCEPTED, check the temple limit
    if (mappedStatus === 'ACCEPTED') {
      // Get the event's age category to check if it has unlimited participants
      const eventWithAgeCategory = await tx.mst_event.findUnique({
        where: { id: registration.event.id },
        include: {
          age_category: true
        }
      });

      if (!eventWithAgeCategory) {
        throw new Error('Event not found');
      }

      // Only apply the 3-participant limit for non-unlimited age categories
      if (!isUnlimitedAgeCategory(eventWithAgeCategory.age_category.name)) {
        // Count current ACCEPTED registrations for this temple and event for the same year
        const currentYear = registration.year || new Date().getFullYear();
        const acceptedCount = await tx.ind_event_registration.count({
          where: {
            event_id: registration.event.id,
            is_deleted: false,
            status: 'ACCEPTED',
            year: currentYear,
            user: {
              temple_id: registration.user.temple_id
            }
          }
        });

        // If the current registration is already ACCEPTED, we can keep it as ACCEPTED
        const isCurrentlyAccepted = registration.status === 'ACCEPTED';
        
        // If we already have 3 ACCEPTED registrations and this one isn't currently ACCEPTED, reject the update
        if (acceptedCount >= 3 && !isCurrentlyAccepted) {
          throw new Error('Cannot approve registration: Temple already has 3 approved participants for this event');
        }
      }
    }

    // Update the registration status atomically
    const updatedRegistration = await tx.ind_event_registration.update({
      where: { id: registration_id },
      data: { status: mappedStatus }
    });

    // Log the action
    await tx.audit_log.create({
      data: {
        user_id: temple_admin_id,
        action: 'UPDATE_REGISTRATION_STATUS',
        table_name: 'Ind_event_registration',
        record_id: registration_id,
        old_value: JSON.stringify({ status: registration.status }),
        new_value: JSON.stringify({ status: mappedStatus })
      }
    });

    return updatedRegistration;
  }, {
    isolationLevel: 'Serializable',
    timeout: 10000 // 10 second timeout
  });
}


async function getTempleParticipants(temple_id, filters = {}) {
  try {
    console.log('getTempleParticipants called with:', { temple_id, filters });

    // First verify the temple exists
    const temple = await prisma.mst_temple.findUnique({
      where: { id: temple_id }
    });

    if (!temple) {
      console.error('Temple not found:', temple_id);
      throw new Error(`Temple with ID ${temple_id} not found`);
    }

    console.log('Found temple:', temple);

    // First check if there are any users from this temple
    const templeUsers = await prisma.profile.count({
      where: {
        temple_id: temple_id,
        is_deleted: false
      }
    });
    console.log('Number of users in temple:', templeUsers);

  const currentYear = filters.year ? parseInt(filters.year) : new Date().getFullYear();
  
  const where = {
    user: {
      temple_id: temple_id
    },
    is_deleted: false,
    year: currentYear  // Only show current year data
  };

  // Add optional filters
    if (filters.event_ids && filters.event_ids.length > 0) {
      where.event_id = {
        in: filters.event_ids
      };
    } else if (filters.event_id) {
    where.event_id = filters.event_id;
  }
    // If filters.status is provided, filter by status, otherwise show all statuses
  if (filters.status) {
    where.status = filters.status;
  }

    console.log('Query where clause:', JSON.stringify(where, null, 2));

    // First try a count query to verify we can find records
    const count = await prisma.ind_event_registration.count({
      where
    });
    console.log('Found registration count:', count);

    if (count === 0) {
      console.log('No registrations found for temple:', temple_id);
      return []; // Return empty array instead of throwing error
    }

  const participants = await prisma.ind_event_registration.findMany({
    where,
    include: {
      user: {
        select: {
            id: true,
          first_name: true,
          last_name: true,
          email: true,
          phone: true,
          gender: true,
            dob: true,
            temple_id: true,
            user: {
              select: {
                email: true
              }
            }
        }
      },
      event: {
          include: {
          event_type: {
            select: {
              name: true,
              type: true
            }
            },
            age_category: {
              select: {
                name: true
            }
          }
        }
      },
      event_result: {
        select: {
          rank: true,
          points: true
        }
      }
    }
  });

    // Transform the data to include event name from event_type and ensure email is available
    const transformedParticipants = participants.map(participant => ({
      ...participant,
      bib_number: getBibNumber(participant.user.temple_id || temple_id, participant.user.id),
      user: {
        ...participant.user,
        email: participant.user.email || participant.user.user?.email || null
      },
      event: {
        ...participant.event,
        name: participant.event.event_type.name
      }
    }));

    console.log('Query result:', {
      participantCount: transformedParticipants.length,
      firstParticipant: transformedParticipants[0] || null
    });

    return transformedParticipants;
  } catch (error) {
    console.error('Error in getTempleParticipants:', {
      error: error.message,
      stack: error.stack,
      temple_id,
      filters
    });
    throw error;
  }
}

async function getTempleTeams(temple_id, filters = {}) {
  try {
    console.log('getTempleTeams called with:', { temple_id, filters });

  const currentYear = filters.year ? parseInt(filters.year) : new Date().getFullYear();

  const where = {
    temple_id: temple_id,
    is_deleted: false,
    year: currentYear
  };

  if (filters.event_id) {
    where.event_id = filters.event_id;
  }

    // If filters.status is provided, use it; otherwise return ACCEPTED and PENDING
    if (filters.status) {
      where.status = filters.status;
    } else {
      // Return both ACCEPTED and PENDING statuses
      where.status = {
        in: ['ACCEPTED', 'PENDING']
      };
    }

    console.log('Using where clause:', where);

  const teams = await prisma.team_event_registration.findMany({
    where,
    include: {
      event: {
          include: {
            event_type: true,
            age_category: {
        select: {
                name: true
            }
          }
        }
      },
      event_result: {
        select: {
          rank: true,
          points: true
        }
      }
    }
  });

    console.log('Found teams:', teams);

  // Get member details for each team
  const teamsWithMembers = await Promise.all(teams.map(async (team) => {
      try {
        const memberIds = team.member_user_ids ? team.member_user_ids.split(',').map(id => parseInt(id)) : [];
        console.log('Member IDs for team', team.id, ':', memberIds);

    const members = await prisma.profile.findMany({
      where: { id: { in: memberIds } },
      select: {
        id: true,
        first_name: true,
        last_name: true,
        email: true,
        phone: true,
        gender: true,
            dob: true,
            aadhar_number: true
      }
    });

        console.log('Found members for team', team.id, ':', members);

        return {
          ...team,
          members,
          event: {
            ...team.event,
            name: team.event?.event_type?.name || 'Unknown Event'
          }
        };
      } catch (error) {
        console.error('Error processing team', team.id, ':', error);
        return {
          ...team,
          members: [],
          event: {
            ...team.event,
            name: team.event?.event_type?.name || 'Unknown Event'
          }
        };
      }
  }));

  return teamsWithMembers;
  } catch (error) {
    console.error('Error in getTempleTeams:', error);
    throw error;
  }
}

async function generateTempleReport(temple_id, filters = {}) {
  // Get all participants and their results
  const participants = await getTempleParticipants(temple_id, filters);
  
  // Get all teams and their results
  const teams = await getTempleTeams(temple_id, filters);

  // Calculate statistics
  const stats = {
    total_participants: participants.length,
    total_teams: teams.length,
    individual_events: {},
    team_events: {},
    medals: {
      gold: 0,
      silver: 0,
      bronze: 0
    },
    total_points: 0
  };

  // Process individual event results
  participants.forEach(participant => {
    const eventName = participant.event.name;
    if (!stats.individual_events[eventName]) {
      stats.individual_events[eventName] = {
        participants: 0,
        medals: { gold: 0, silver: 0, bronze: 0 }
      };
    }
    stats.individual_events[eventName].participants++;

    if (participant.event_result) {
      if (participant.event_result.rank === 'FIRST') {
        stats.medals.gold++;
        stats.individual_events[eventName].medals.gold++;
      } else if (participant.event_result.rank === 'SECOND') {
        stats.medals.silver++;
        stats.individual_events[eventName].medals.silver++;
      } else if (participant.event_result.rank === 'THIRD') {
        stats.medals.bronze++;
        stats.individual_events[eventName].medals.bronze++;
      }
      stats.total_points += participant.event_result.points;
    }
  });

  // Process team event results
  teams.forEach(team => {
    const eventName = team.event.name;
    if (!stats.team_events[eventName]) {
      stats.team_events[eventName] = {
        teams: 0,
        medals: { gold: 0, silver: 0, bronze: 0 }
      };
    }
    stats.team_events[eventName].teams++;

    if (team.event_result) {
      if (team.event_result.rank === 'FIRST') {
        stats.medals.gold++;
        stats.team_events[eventName].medals.gold++;
      } else if (team.event_result.rank === 'SECOND') {
        stats.medals.silver++;
        stats.team_events[eventName].medals.silver++;
      } else if (team.event_result.rank === 'THIRD') {
        stats.medals.bronze++;
        stats.team_events[eventName].medals.bronze++;
      }
      stats.total_points += team.event_result.points;
    }
  });

  return {
    temple_id,
    stats,
    participants,
    teams
  };
}


/**
 * Per-temple registration counts and points for a year, in 2 queries total
 * (instead of several queries per temple). Returns Map<temple_id, stats>.
 *
 * - total/accepted/pending/declined: individual registrations by status.
 * - accepted_points: points from ACCEPTED individual + ACCEPTED team results
 *   (used by the temple-management screens).
 * - report_points / report_participants: same numbers generateTempleReport()
 *   gives in stats.total_points / stats.total_participants (all individual
 *   statuses, team ACCEPTED+PENDING).
 */
async function getTempleStatsByYear(year) {
  const [indRegs, teamRegs] = await Promise.all([
    prisma.ind_event_registration.findMany({
      where: { year, is_deleted: false },
      select: {
        status: true,
        user: { select: { temple_id: true } },
        event_result: { select: { points: true } }
      }
    }),
    prisma.team_event_registration.findMany({
      where: { year, is_deleted: false },
      select: {
        status: true,
        temple_id: true,
        event_result: { select: { points: true } }
      }
    })
  ]);

  const stats = new Map();
  const get = (id) => {
    if (!stats.has(id)) {
      stats.set(id, {
        total: 0, accepted: 0, pending: 0, declined: 0,
        accepted_points: 0, report_points: 0, report_participants: 0
      });
    }
    return stats.get(id);
  };

  for (const r of indRegs) {
    const templeId = r.user?.temple_id;
    if (templeId == null) continue;
    const s = get(templeId);
    const points = r.event_result?.points || 0;
    s.total++;
    s.report_participants++;
    s.report_points += points;
    if (r.status === 'ACCEPTED') { s.accepted++; s.accepted_points += points; }
    else if (r.status === 'PENDING') s.pending++;
    else if (r.status === 'DECLINED') s.declined++;
  }

  for (const r of teamRegs) {
    if (r.temple_id == null) continue;
    const s = get(r.temple_id);
    const points = r.event_result?.points || 0;
    if (r.status === 'ACCEPTED') s.accepted_points += points;
    if (r.status === 'ACCEPTED' || r.status === 'PENDING') s.report_points += points;
  }

  return stats;
}

/**
 * Temple-management rows (temples + stats + temple admin contacts) for a year.
 * 3 queries total regardless of temple count.
 */
async function getTempleManagementData(year) {
  const [temples, admins, statsByTemple] = await Promise.all([
    prisma.mst_temple.findMany({ where: { is_deleted: false }, orderBy: { name: 'asc' } }),
    prisma.profile.findMany({
      where: { role_id: 2, is_deleted: false },
      select: { temple_id: true, first_name: true, last_name: true, email: true, phone: true }
    }),
    getTempleStatsByYear(year)
  ]);

  const adminsByTemple = new Map();
  for (const a of admins) {
    if (!adminsByTemple.has(a.temple_id)) adminsByTemple.set(a.temple_id, []);
    adminsByTemple.get(a.temple_id).push({
      name: `${a.first_name} ${a.last_name || ''}`.trim(),
      email: a.email,
      phone: a.phone
    });
  }

  return temples.map((temple) => {
    const s = statsByTemple.get(temple.id);
    return {
      ...temple,
      total_participants: s?.total || 0,
      total_points: s?.accepted_points || 0,
      accepted_participants: s?.accepted || 0,
      pending_participants: s?.pending || 0,
      declined_participants: s?.declined || 0,
      temple_admins: adminsByTemple.get(temple.id) || []
    };
  });
}

//get age categories

async function getAgeCategories() {
  try {
    console.log('Fetching age categories...');
    const ageCategories = await prisma.mst_age_category.findMany({
      where: {
        is_deleted: false
      },
      select: {
        id: true,
        name: true,
        from_age: true,
        to_age: true
      },
      orderBy: {
        from_age: 'asc'
      }
    });
    console.log('Found age categories:', ageCategories);
    return ageCategories;
  } catch (error) {
    console.error('Error in getAgeCategories:', error);
    throw error;
  }
}

async function getEventsByAgeCategory(ageCategory, gender) {
  try {
    console.log('Fetching events for age category:', ageCategory, 'and gender:', gender);

    // Build the where clause
    const whereClause = {
      is_deleted: false,
      event_type: {
        type: 'INDIVIDUAL'
      }
    };

    // If age category is not "All", add age category filter
    if (ageCategory !== 'All') {
      // First get the age category details
      const ageGroup = await prisma.mst_age_category.findFirst({
        where: {
          name: ageCategory,
          is_deleted: false
        }
      });

      if (!ageGroup) {
        console.log('Age category not found:', ageCategory);
        throw new Error('Age category not found');
      }

      console.log('Found age group:', ageGroup);
      whereClause.age_category_id = ageGroup.id;
    }

    // Add gender filter if specified
    if (gender && gender !== 'ALL') {
      whereClause.gender = gender;
    }

    console.log('Using where clause:', whereClause);

    // Get individual events with proper joins
    const events = await prisma.mst_event.findMany({
      where: whereClause,
      include: {
        event_type: true,
        age_category: true
      }
    });

    console.log('Found events:', events);

    // Transform the data to include event type details directly
    const transformedEvents = events.map(event => ({
      id: event.id,
      name: event.event_type.name,
      type: event.event_type.type,
      gender: event.gender,
      age_category_id: event.age_category_id,
      age_category: event.age_category.name,
      participant_count: event.event_type.participant_count
    }));

    // Sort events by name
    transformedEvents.sort((a, b) => a.name.localeCompare(b.name));

    console.log('Transformed events:', transformedEvents);
    return transformedEvents;
  } catch (error) {
    console.error('Error in getEventsByAgeCategory:', error);
    throw error;
  }
}

async function getTeamEvents(year = null) {
  try {
    const currentYear = year ? parseInt(year) : new Date().getFullYear();
    console.log('Fetching team events for year:', currentYear);

    // Get team events with proper joins
    const events = await prisma.mst_event.findMany({
      where: {
        is_deleted: false,
        event_type: {
          type: 'TEAM'
        }
      },
      include: {
        event_type: true,
        age_category: true
      }
    });

    console.log('Found team events:', events);

    // Transform the data to include event type details and registered temples
    const transformedEvents = await Promise.all(events.map(async (event) => {
      // Get registered temples for this event for current year
      const teamRegistrations = await prisma.team_event_registration.findMany({
        where: {
          event_id: event.id,
          is_deleted: false,
          status: 'ACCEPTED',
          year: currentYear
        },
        include: {
          temple: true, 
          event_result: true
        }
      });

      // Group registrations by temple and count teams/members
      const templeStats = {};
      teamRegistrations.forEach(registration => {
        const templeId = registration.temple_id;
        const templeName = registration.temple.name;
        
        if (!templeStats[templeId]) {
                  templeStats[templeId] = {
          temple_name: templeName,
          team_count: 0,
          member_count: 0,
          result: null,
          registration_ids: []
        };
        }
        
        templeStats[templeId].team_count += 1;
        templeStats[templeId].registration_ids.push(registration.id);
        if (registration.member_user_ids) {
          templeStats[templeId].member_count += registration.member_user_ids.split(',').length;
        }
        // Store the result from the first registration (assuming all registrations for a temple have the same result)
        if (registration.event_result && !templeStats[templeId].result) {
          templeStats[templeId].result = {
            rank: registration.event_result.rank,
            points: registration.event_result.points
          };
        }
      });

      const registeredTemples = Object.values(templeStats);

      return {
        id: event.id,
        event_type: {
          name: event.event_type.name,
          type: event.event_type.type,
          participant_count: event.event_type.participant_count
        },
        gender: event.gender,
        age_category_id: event.age_category_id,
        age_category: event.age_category.name,
        registered_temples: registeredTemples
      };
    }));

    // Sort events by name
    transformedEvents.sort((a, b) => a.event_type.name.localeCompare(b.event_type.name));

    console.log('Transformed team events with registered temples:', transformedEvents);
    return transformedEvents;
  } catch (error) {
    console.error('Error in getTeamEvents:', error);
    throw error;
  }
}

// Get participants for a specific event
async function getEventParticipants(eventId, year = null) {
  try {
    const currentYear = year ? parseInt(year) : new Date().getFullYear();
    console.log('Fetching participants for event:', eventId, 'year:', currentYear);

    // First, get the event details to determine if it's individual or team
    const event = await prisma.mst_event.findFirst({
      where: { 
        id: eventId,
        is_deleted: false
      },
      include: {
        event_type: true,
        age_category: true
      }
    });

    if (!event) {
      throw new Error('Event not found');
    }

    console.log('Event found:', event);
    console.log('Event type:', event.event_type.type);

    let participants = [];

    if (event.event_type.type === 'INDIVIDUAL') {
      console.log('Fetching individual registrations for event:', eventId);
      
      // First, let's check if there are any registrations at all
      const registrationCount = await prisma.ind_event_registration.count({
        where: {
          event_id: eventId,
          is_deleted: false,
          status: 'ACCEPTED',
          year: currentYear  // Only count current year data
        }
      });
      console.log('Total approved individual registrations found:', registrationCount);

      // Get individual registrations for this event
      const individualRegistrations = await prisma.ind_event_registration.findMany({
        where: {
          event_id: eventId,
          is_deleted: false,
          status: 'ACCEPTED',
          year: currentYear  // Only show current year data
        },
        include: {
          user: {
            select: {
              id: true,
              first_name: true,
              last_name: true,
              email: true,
              phone: true,
              aadhar_number: true,
              gender: true,
              dob: true,
              temple: {
                select: {
                  id: true,
                  name: true
                }
              }
            }
          },
          event_result: true
          // Note: performances are fetched separately to handle schema differences
        }
      });

      console.log('Individual registrations found:', individualRegistrations.length);
      console.log('First registration sample:', individualRegistrations[0] || 'None');

      // Fetch performances separately to handle schema differences gracefully
      const registrationIds = individualRegistrations.map(reg => reg.id);
      let performancesMap = {};
      
      if (registrationIds.length > 0) {
        try {
          // Use raw query to handle schema differences - try new schema first
          let performances = [];
          
          try {
            // Try with new schema (performance_1, performance_2, performance_3)
            performances = await prisma.$queryRawUnsafe(`
              SELECT registration_id, 
                     performance_1,
                     performance_2,
                     performance_3,
                     heat_number
              FROM event_performance
              WHERE registration_id IN (${registrationIds.map((_, i) => '?').join(',')})
                AND year = ?
            `, ...registrationIds, currentYear);
          } catch (error1) {
            // If that fails, try with old schema (heat_time)
            try {
              performances = await prisma.$queryRawUnsafe(`
                SELECT registration_id, 
                       heat_time as performance_1,
                       NULL as performance_2,
                       NULL as performance_3,
                       heat_number
                FROM event_performance
                WHERE registration_id IN (${registrationIds.map((_, i) => '?').join(',')})
                  AND year = ?
              `, ...registrationIds, currentYear);
            } catch (error2) {
              // If both fail, check what columns actually exist
              console.warn('Error fetching performances with both schemas:', error2.message);
              // Continue without performance data
              performances = [];
            }
          }
          
          // Build map of registration_id -> performance
          performances.forEach(perf => {
            if (!performancesMap[perf.registration_id]) {
              performancesMap[perf.registration_id] = [];
            }
            performancesMap[perf.registration_id].push(perf);
          });
        } catch (error) {
          console.warn('Error fetching performances, continuing without performance data:', error.message);
          // Continue without performance data
        }
      }

      participants = individualRegistrations.map(reg => {
        // Get the first performance record if available (or use null)
        const performance = performancesMap[reg.id] && performancesMap[reg.id].length > 0 
          ? performancesMap[reg.id][0] 
          : null;
        
        // Performance data is already normalized by raw query (handles both schemas)
        const performance_1 = performance?.performance_1 !== undefined && performance?.performance_1 !== null 
          ? String(performance.performance_1) 
          : null;
        const performance_2 = performance?.performance_2 !== undefined && performance?.performance_2 !== null 
          ? String(performance.performance_2) 
          : null;
        const performance_3 = performance?.performance_3 !== undefined && performance?.performance_3 !== null 
          ? String(performance.performance_3) 
          : null;
        const timing = performance_1; // Alias for compatibility
        
        return {
          id: reg.id,
          user_id: reg.user.id,
          registration_type: 'INDIVIDUAL',
          participant_name: `${reg.user.first_name} ${reg.user.last_name || ''}`.trim(),
          temple_name: reg.user.temple.name,
          bib_number: getBibNumber(reg.user.temple?.id, reg.user.id),
          age_category: event.age_category.name,
          gender: reg.user.gender,
          phone: reg.user.phone,
          aadhar_number: reg.user.aadhar_number,
          date_of_birth: reg.user.dob,
          registration_status: reg.status,
          year: reg.year,
          result: reg.event_result ? {
            rank: reg.event_result.rank,
            points: reg.event_result.points
          } : null,
          registered_at: reg.created_at,
          performance_1: performance_1,
          performance_2: performance_2,
          performance_3: performance_3,
          heat_number: performance?.heat_number || null,
          timing: timing // Alias for compatibility with existing code
        };
      });

    } else if (event.event_type.type === 'TEAM') {
      console.log('Fetching team registrations for event:', eventId);
      
      // First, let's check if there are any team registrations
      const teamRegistrationCount = await prisma.team_event_registration.count({
        where: {
          event_id: eventId,
          is_deleted: false,
          status: 'ACCEPTED',
          year: currentYear  // Only count current year data
        }
      });
      console.log('Total approved team registrations found:', teamRegistrationCount);

      // Get team registrations for this event
      const teamRegistrations = await prisma.team_event_registration.findMany({
        where: {
          event_id: eventId,
          is_deleted: false,
          status: 'ACCEPTED',
          year: currentYear  // Only show current year data
        },
        include: {
          temple: true,
          event_result: true
        }
      });

      console.log('Team registrations found:', teamRegistrations.length);
      console.log('First team registration sample:', teamRegistrations[0] || 'None');

      participants = teamRegistrations.map(reg => ({
        id: reg.id,
        registration_type: 'TEAM',
        team_name: `${reg.temple.name} Team`,
        temple_name: reg.temple.name,
        age_category: event.age_category.name,
        gender: event.gender,
        member_count: reg.member_user_ids ? reg.member_user_ids.split(',').length : 0,
        registration_status: reg.status,
        year: reg.year,
        result: reg.event_result ? {
          rank: reg.event_result.rank,
          points: reg.event_result.points
        } : null,
        registered_at: reg.created_at
      }));
    }

    console.log('Final participants array length:', participants.length);
    console.log('First participant sample:', participants[0] || 'None');
    return participants;

  } catch (error) {
    console.error('Error in getEventParticipants:', error);
    throw error;
  }
}

async function updateTeamRegistration(registrationId, member_user_ids, temple_admin_id) {
  // Check if team event registration deadline has passed
  const lastDateSetting = await prisma.settings.findUnique({
    where: { name: 'REG_LAST_DATE_TEAM' }
  });

  console.log('Team update deadline check:', {
    settingFound: !!lastDateSetting,
    settingValue: lastDateSetting?.value
  });

  if (lastDateSetting && lastDateSetting.value) {
    try {
      // Parse the date string (format: 'YYYY-MM-DD' or 'YYYY-M-D')
      // Create date in local timezone to avoid timezone issues
      const dateParts = lastDateSetting.value.split('-');
      if (dateParts.length === 3) {
        const year = parseInt(dateParts[0], 10);
        const month = parseInt(dateParts[1], 10) - 1; // Month is 0-indexed
        const day = parseInt(dateParts[2], 10);
        
        // Validate parsed values
        if (isNaN(year) || isNaN(month) || isNaN(day)) {
          console.error('Invalid date values:', { year, month, day, original: lastDateSetting.value });
          throw new Error('Invalid date format in team registration deadline');
        }
        
        // Compare dates at day level (ignore time) using local timezone
        // Create dates in local timezone to avoid timezone conversion issues
        const lastDateOnly = new Date(year, month, day);
        lastDateOnly.setHours(0, 0, 0, 0); // Set to start of day for comparison
        
        const currentDateOnly = new Date();
        currentDateOnly.setHours(0, 0, 0, 0); // Set to start of day for comparison
        
        // Format dates for logging (YYYY-MM-DD)
        const lastDateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const currentDateStr = `${currentDateOnly.getFullYear()}-${String(currentDateOnly.getMonth() + 1).padStart(2, '0')}-${String(currentDateOnly.getDate()).padStart(2, '0')}`;
        
        console.log('Team update date comparison:', {
          lastDateString: lastDateSetting.value,
          lastDateParsed: lastDateStr,
          currentDateStr: currentDateStr,
          lastDateTimestamp: lastDateOnly.getTime(),
          currentDateTimestamp: currentDateOnly.getTime(),
          isAfterDeadline: currentDateOnly > lastDateOnly
        });

        // Block team update if current date is AFTER the last date
        // This blocks team updates after the last date
        if (currentDateOnly > lastDateOnly) {
          throw new Error(`Team registration update closed. The last date for team registration was ${lastDateSetting.value}.`);
        }
      } else {
        console.error('Invalid date format - expected YYYY-MM-DD, got:', lastDateSetting.value);
        throw new Error('Invalid date format in team registration deadline');
      }
    } catch (dateError) {
      // If date parsing fails, log and block team update for safety
      console.error('Error parsing team registration deadline date:', dateError);
      // Re-throw the error to block team update if date parsing fails
      throw dateError;
    }
  } else {
    console.log('No team registration deadline setting found - allowing team update');
  }

  try {
    console.log('updateTeamRegistration called with:', { registrationId, member_user_ids, temple_admin_id });

    // Get the existing registration
    const existingRegistration = await prisma.team_event_registration.findUnique({
      where: { id: registrationId },
      include: {
        temple: true,
        event: {
          include: {
            event_type: true
          }
        }
      }
    });

    if (!existingRegistration) {
      throw new Error('Team registration not found');
    }

    // Verify the temple admin exists and has the correct role
    const admin = await prisma.profile.findUnique({
      where: { user_id: temple_admin_id },
      select: { role_id: true, temple_id: true }
    });

    if (!admin || admin.role_id !== 2) { // Assuming 2 is TEMPLE_ADMIN role_id
      throw new Error('Unauthorized: Only temple admins can update team registrations');
    }

    // Verify the temple admin belongs to the same temple as the team
    if (admin.temple_id !== existingRegistration.temple_id) {
      throw new Error('Unauthorized: Cannot update teams from other temples');
    }

    // Verify all new members belong to the same temple
    const members = await prisma.profile.findMany({
      where: {
        id: { in: member_user_ids }
      },
      select: { temple_id: true, id: true }
    });

    console.log('Found members:', members);

    // Check if all requested members were found
    if (members.length !== member_user_ids.length) {
      const foundIds = members.map(m => m.id);
      const missingIds = member_user_ids.filter(id => !foundIds.includes(id));
      throw new Error(`Some member IDs not found: ${missingIds.join(', ')}`);
    }

    const invalidMembers = members.filter(member => member.temple_id !== existingRegistration.temple_id);
    if (invalidMembers.length > 0) {
      throw new Error(`All team members must belong to the same temple. Invalid members: ${invalidMembers.map(m => m.id).join(', ')}`);
    }

    console.log('Updating team registration...');

    const updatedRegistration = await prisma.team_event_registration.update({
      where: { id: registrationId },
      data: {
        member_user_ids: member_user_ids.join(','),
        modified_at: new Date()
      },
      include: {
        temple: true,
        event: {
          include: {
            event_type: true
          }
        }
      }
    });

    console.log('Team registration updated:', updatedRegistration);

    // Log the action
    await prisma.audit_log.create({
      data: {
        user_id: temple_admin_id,
        action: 'UPDATE_TEAM',
        table_name: 'Team_event_registration',
        record_id: registrationId,
        old_value: JSON.stringify(existingRegistration),
        new_value: JSON.stringify(updatedRegistration)
      }
    });

    console.log('Audit log created successfully');

    return updatedRegistration;
  } catch (error) {
    console.error('Error in updateTeamRegistration:', error);
    throw error;
  }
}

// Get event result ID by rank and event type
async function getEventResultId(eventTypeId, rank) {
  try {
    const result = await prisma.mst_event_result.findFirst({
      where: {
        event_type_id: eventTypeId,
        rank: rank
      }
    });
    return result?.id;
  } catch (error) {
    console.error('Error getting event result ID:', error);
    throw error;
  }
}

// Get event result ID with zero points for excluded age categories
async function getEventResultIdWithZeroPoints(eventTypeId, rank) {
  try {
    console.log('Getting zero-point result for:', { eventTypeId, rank });
    
    // First, try to find an existing zero-point result
    let result = await prisma.mst_event_result.findFirst({
      where: {
        event_type_id: eventTypeId,
        rank: rank,
        points: 0
      }
    });

    if (result) {
      console.log('Found existing zero-point result:', result.id);
      return result.id;
    }

    // If no zero-point result exists, create one
    console.log('Creating new zero-point result for event type:', eventTypeId, 'rank:', rank);
    const newResult = await prisma.mst_event_result.create({
      data: {
        event_type_id: eventTypeId,
        rank: rank,
        points: 0
      }
    });

    console.log('Created zero-point result:', newResult.id);
    return newResult.id;
  } catch (error) {
    console.error('Error getting/creating zero-point result:', error);
    throw error;
  }
}

// Update individual event result
async function updateIndividualEventResult(registrationId, rank, staffUserId) {
  try {
    console.log('Updating individual event result:', { registrationId, rank, staffUserId });

    // Get the registration with event details
    const registration = await prisma.ind_event_registration.findUnique({
      where: { id: registrationId },
      include: {
        event: {
          include: {
            event_type: true,
            age_category: true
          }
        }
      }
    });

    if (!registration) {
      throw new Error('Registration not found');
    }

    let resultId = null;
    let rankValue = null;

    // Check if this age category should be excluded from points
    const participantAgeCategory = registration.event.age_category.name;
    const shouldExcludePoints = isExcludedAgeCategory(participantAgeCategory);

    console.log('Age category check:', { 
      participantAgeCategory, 
      shouldExcludePoints
    });

    if (rank === 'CLEAR') {
      // Clear the result by setting event_result_id to null
      resultId = null;
      rankValue = 'CLEARED';
    } else {
      // Check if this age category should receive points
      if (shouldExcludePoints) {
        // For excluded age categories, create or find a result with 0 points
        resultId = await getEventResultIdWithZeroPoints(registration.event.event_type_id, rank);
        if (!resultId) {
          throw new Error(`Zero-point result not found for rank: ${rank}`);
        }
        console.log('Using zero-point result for excluded age category:', participantAgeCategory);
      } else {
        // Get the normal event result ID for the specified rank
        resultId = await getEventResultId(registration.event.event_type_id, rank);
        if (!resultId) {
          throw new Error(`Result not found for rank: ${rank}`);
        }
        console.log('Using normal result with points for age category:', participantAgeCategory);
      }
      rankValue = rank;
    }

    // Update the registration with the result
    const updatedRegistration = await prisma.ind_event_registration.update({
      where: { id: registrationId },
      data: { 
        event_result_id: resultId,
        modified_at: new Date()
      },
      include: {
        event_result: true,
        user: true
      }
    });

    // Log the action
    await prisma.audit_log.create({
      data: {
        user_id: staffUserId,
        action: 'UPDATE_INDIVIDUAL_RESULT',
        table_name: 'Ind_event_registration',
        record_id: registrationId,
        old_value: JSON.stringify({ event_result_id: registration.event_result_id }),
        new_value: JSON.stringify({ event_result_id: resultId, rank: rankValue })
      }
    });

    console.log('Individual event result updated successfully');
    return updatedRegistration;
  } catch (error) {
    console.error('Error updating individual event result:', error);
    throw error;
  }
}

// Update team event result
async function updateTeamEventResult(registrationId, rank, staffUserId) {
  try {
    console.log('Updating team event result:', { registrationId, rank, staffUserId });

    // Get the registration with event details
    const registration = await prisma.team_event_registration.findUnique({
      where: { id: registrationId },
      include: {
        event: {
          include: {
            event_type: true
          }
        }
      }
    });

    if (!registration) {
      throw new Error('Team registration not found');
    }

    let resultId = null;
    let rankValue = null;

    if (rank === 'CLEAR') {
      // Clear the result by setting event_result_id to null
      resultId = null;
      rankValue = 'CLEARED';
    } else {
      // Get the event result ID for the specified rank
      resultId = await getEventResultId(registration.event.event_type_id, rank);
      if (!resultId) {
        throw new Error(`Result not found for rank: ${rank}`);
      }
      rankValue = rank;
    }

    // Update the registration with the result
    const updatedRegistration = await prisma.team_event_registration.update({
      where: { id: registrationId },
      data: { 
        event_result_id: resultId,
        modified_at: new Date()
      },
      include: {
        event_result: true,
        temple: true
      }
    });

    // Log the action
    await prisma.audit_log.create({
      data: {
        user_id: staffUserId,
        action: 'UPDATE_TEAM_RESULT',
        table_name: 'Team_event_registration',
        record_id: registrationId,
        old_value: JSON.stringify({ event_result_id: registration.event_result_id }),
        new_value: JSON.stringify({ event_result_id: resultId, rank: rankValue })
      }
    });

    console.log('Team event result updated successfully');
    return updatedRegistration;
  } catch (error) {
    console.error('Error updating team event result:', error);
    throw error;
  }
}

// Get team participants for a specific registration
async function getTeamParticipants(registrationId) {
  try {
    console.log('Fetching team participants for registration:', registrationId);

    // Get the team registration details
    const registration = await prisma.team_event_registration.findUnique({
      where: { id: registrationId },
      include: {
        temple: true
      }
    });

    if (!registration) {
      throw new Error('Team registration not found');
    }

    // Parse member user IDs
    const memberUserIds = registration.member_user_ids 
      ? registration.member_user_ids.split(',').map(id => parseInt(id.trim()))
      : [];

    if (memberUserIds.length === 0) {
      return [];
    }

    // Get participant details
    const participants = await prisma.profile.findMany({
      where: {
        id: { in: memberUserIds }
      },
      select: {
        id: true,
        first_name: true,
        last_name: true,
        aadhar_number: true,
        phone: true,
        email: true,
        gender: true,
        dob: true
      }
    });

    console.log('Found team participants:', participants.length);
    return participants;
  } catch (error) {
    console.error('Error in getTeamParticipants:', error);
    throw error;
  }
}

// Get team registration details including result
async function getTeamRegistrationDetails(registrationId) {
  try {
    console.log('Fetching team registration details for:', registrationId);

    const registration = await prisma.team_event_registration.findUnique({
      where: { id: registrationId },
      include: {
        temple: true,
        event_result: {
          select: {
            rank: true,
            points: true
          }
        }
      }
    });

    if (!registration) {
      throw new Error('Team registration not found');
    }

    console.log('Found team registration details:', registration);
    return registration;
  } catch (error) {
    console.error('Error in getTeamRegistrationDetails:', error);
    throw error;
  }
}

// Batch fetch team registrations with participants for multiple registration IDs
async function getBatchTeamData(registrationIds) {
  try {
    console.log('Batch fetching team data for registrations:', registrationIds);

    if (!registrationIds || registrationIds.length === 0) {
      return {};
    }

    // Parse all IDs to integers
    const parsedIds = registrationIds.map(id => parseInt(id)).filter(id => !isNaN(id));

    // Fetch all registrations in a single query
    const registrations = await prisma.team_event_registration.findMany({
      where: { 
        id: { in: parsedIds }
      },
      include: {
        temple: true,
        event_result: {
          select: {
            rank: true,
            points: true
          }
        }
      }
    });

    // Collect all member user IDs across all registrations
    const allMemberIds = new Set();
    registrations.forEach(registration => {
      if (registration.member_user_ids) {
        registration.member_user_ids.split(',').forEach(id => {
          const parsedId = parseInt(id.trim());
          if (!isNaN(parsedId)) {
            allMemberIds.add(parsedId);
          }
        });
      }
    });

    // Fetch all participants in a single query
    const participants = await prisma.profile.findMany({
      where: {
        id: { in: Array.from(allMemberIds) }
      },
      select: {
        id: true,
        first_name: true,
        last_name: true,
        aadhar_number: true,
        phone: true,
        email: true,
        gender: true,
        dob: true
      }
    });

    // Create a map of participant ID to participant data
    const participantMap = {};
    participants.forEach(p => {
      participantMap[p.id] = p;
    });

    // Build the result object keyed by registration ID
    const result = {};
    registrations.forEach(registration => {
      const memberUserIds = registration.member_user_ids 
        ? registration.member_user_ids.split(',').map(id => parseInt(id.trim())).filter(id => !isNaN(id))
        : [];
      
      const teamParticipants = memberUserIds
        .map(id => participantMap[id])
        .filter(p => p !== undefined);

      result[registration.id] = {
        registration: {
          id: registration.id,
          temple_id: registration.temple_id,
          event_id: registration.event_id,
          temple: registration.temple,
          event_result: registration.event_result
        },
        participants: teamParticipants
      };
    });

    console.log('Batch fetched team data for', Object.keys(result).length, 'registrations');
    return result;
  } catch (error) {
    console.error('Error in getBatchTeamData:', error);
    throw error;
  }
}

// Delete a team registration (soft delete)
async function deleteTeamRegistration(registrationId, templeId) {
  // Check if team event registration deadline has passed
  const lastDateSetting = await prisma.settings.findUnique({
    where: { name: 'REG_LAST_DATE_TEAM' }
  });

  console.log('Team deletion deadline check:', {
    settingFound: !!lastDateSetting,
    settingValue: lastDateSetting?.value
  });

  if (lastDateSetting && lastDateSetting.value) {
    try {
      // Parse the date string (format: 'YYYY-MM-DD' or 'YYYY-M-D')
      // Create date in local timezone to avoid timezone issues
      const dateParts = lastDateSetting.value.split('-');
      if (dateParts.length === 3) {
        const year = parseInt(dateParts[0], 10);
        const month = parseInt(dateParts[1], 10) - 1; // Month is 0-indexed
        const day = parseInt(dateParts[2], 10);
        
        // Validate parsed values
        if (isNaN(year) || isNaN(month) || isNaN(day)) {
          console.error('Invalid date values:', { year, month, day, original: lastDateSetting.value });
          throw new Error('Invalid date format in team registration deadline');
        }
        
        // Compare dates at day level (ignore time) using local timezone
        // Create dates in local timezone to avoid timezone conversion issues
        const lastDateOnly = new Date(year, month, day);
        lastDateOnly.setHours(0, 0, 0, 0); // Set to start of day for comparison
        
        const currentDateOnly = new Date();
        currentDateOnly.setHours(0, 0, 0, 0); // Set to start of day for comparison
        
        // Format dates for logging (YYYY-MM-DD)
        const lastDateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const currentDateStr = `${currentDateOnly.getFullYear()}-${String(currentDateOnly.getMonth() + 1).padStart(2, '0')}-${String(currentDateOnly.getDate()).padStart(2, '0')}`;
        
        console.log('Team deletion date comparison:', {
          lastDateString: lastDateSetting.value,
          lastDateParsed: lastDateStr,
          currentDateStr: currentDateStr,
          lastDateTimestamp: lastDateOnly.getTime(),
          currentDateTimestamp: currentDateOnly.getTime(),
          isAfterDeadline: currentDateOnly > lastDateOnly
        });

        // Block team deletion if current date is AFTER the last date
        // This blocks team deletions after the last date
        if (currentDateOnly > lastDateOnly) {
          throw new Error(`Team registration deletion closed. The last date for team registration changes was ${lastDateSetting.value}.`);
        }
      } else {
        console.error('Invalid date format - expected YYYY-MM-DD, got:', lastDateSetting.value);
        throw new Error('Invalid date format in team registration deadline');
      }
    } catch (dateError) {
      // If date parsing fails, log and block team deletion for safety
      console.error('Error parsing team registration deadline date:', dateError);
      // Re-throw the error to block team deletion if date parsing fails
      throw dateError;
    }
  } else {
    console.log('No team registration deadline setting found - allowing team deletion');
  }

  try {
    console.log('deleteTeamRegistration called with:', { registrationId, templeId });

    // Find the registration
    const registration = await prisma.team_event_registration.findUnique({
      where: { id: registrationId },
      include: {
        event: true
      }
    });

    if (!registration) {
      throw new Error('Team registration not found');
    }

    // Verify the registration belongs to the temple
    if (registration.temple_id !== templeId) {
      throw new Error('You can only delete registrations from your own temple');
    }

    // Log the action before deleting
    await prisma.audit_log.create({
      data: {
        user_id: null,
        action: 'DELETE_TEAM_REGISTRATION',
        table_name: 'Team_event_registration',
        record_id: registrationId,
        old_value: JSON.stringify(registration),
        new_value: null
      }
    });

    // Hard delete the registration (completely remove from database)
    await prisma.team_event_registration.delete({
      where: { id: registrationId }
    });

    console.log('Team registration permanently deleted:', registrationId);
    return { success: true, message: 'Team registration deleted successfully' };
  } catch (error) {
    console.error('Error in deleteTeamRegistration:', error);
    throw error;
  }
}

// Accept a PENDING team registration (only for mixed gender events with less than 3 ACCEPTED)
async function acceptTeamRegistration(registrationId, templeId) {
  try {
    console.log('acceptTeamRegistration called with:', { registrationId, templeId });

    // Find the registration
    const registration = await prisma.team_event_registration.findUnique({
      where: { id: registrationId },
      include: {
        event: true
      }
    });

    if (!registration) {
      throw new Error('Team registration not found');
    }

    // Verify the registration belongs to the temple
    if (registration.temple_id !== templeId) {
      throw new Error('You can only accept registrations from your own temple');
    }

    // Check if registration is PENDING
    if (registration.status !== 'PENDING') {
      throw new Error('Only PENDING registrations can be accepted');
    }

    // Check if it's a mixed gender event
    if (registration.event.gender !== 'MIXED') {
      throw new Error('Accept functionality is only for mixed gender events');
    }

    // Check the count of ACCEPTED teams for this event for the same year
    const teamYear = registration.year || new Date().getFullYear();
    const acceptedTeamsCount = await prisma.team_event_registration.count({
      where: {
        temple_id: templeId,
        event_id: registration.event_id,
        year: teamYear,
        is_deleted: false,
        status: 'ACCEPTED'
      }
    });

    console.log('Current ACCEPTED teams count:', acceptedTeamsCount);

    if (acceptedTeamsCount >= 3) {
      throw new Error('Cannot accept more teams. Maximum 3 teams with ACCEPTED status allowed for mixed gender events.');
    }

    // Update the registration status to ACCEPTED
    const updatedRegistration = await prisma.team_event_registration.update({
      where: { id: registrationId },
      data: {
        status: 'ACCEPTED'
      }
    });

    // Log the action
    await prisma.audit_log.create({
      data: {
        user_id: null,
        action: 'ACCEPT_TEAM_REGISTRATION',
        table_name: 'Team_event_registration',
        record_id: registrationId,
        old_value: JSON.stringify(registration),
        new_value: JSON.stringify(updatedRegistration)
      }
    });

    console.log('Team registration accepted successfully:', registrationId);
    return { success: true, message: 'Team registration accepted successfully' };
  } catch (error) {
    console.error('Error in acceptTeamRegistration:', error);
    throw error;
  }
}

// Get count of ACCEPTED teams for an event in a temple
async function getAcceptedTeamsCount(templeId, eventId, year = null) {
  try {
    const currentYear = year ? parseInt(year) : new Date().getFullYear();
    const count = await prisma.team_event_registration.count({
      where: {
        temple_id: templeId,
        event_id: eventId,
        year: currentYear,
        is_deleted: false,
        status: 'ACCEPTED'
      }
    });
    return count;
  } catch (error) {
    console.error('Error in getAcceptedTeamsCount:', error);
    throw error;
  }
}

export {
  registerParticipant,
  unregisterParticipant,
  registerTeamEvent,
  updateTeamRegistration,
  updateEventResult,
  updateRegistrationStatus,
  getTempleParticipants,
  getTempleTeams,
  generateTempleReport,
  getTempleStatsByYear,
  getTempleManagementData,
  getAgeCategories,
  getEventsByAgeCategory,
  getTeamEvents,
  getEventParticipants,
  updateIndividualEventResult,
  updateTeamEventResult,
  getEventResultId,
  getEventResultIdWithZeroPoints,
  getTeamParticipants,
  getTeamRegistrationDetails,
  getBatchTeamData,
  deleteTeamRegistration,
  acceptTeamRegistration,
  getAcceptedTeamsCount
}; 